import { pool, RowDataPacket } from '../config/database';
import {
  ensureCheckboxMarker,
  parseCheckboxes,
} from './checkboxes';
import {
  ensureFrontmatterTodoIds,
} from './frontmatter';
import { listNoteTaskCandidates, type NoteTaskCandidate } from './noteTasks';
import {
  buildPmTaskOpenUrl,
  buildSynapseNoteUrl,
  createPmSubtasksBatch,
  createPmTask,
  deletePmTask,
  fetchPmProjectTasks,
  fetchPmTaskPriorities,
  fetchPmTaskStatuses,
  normalizePmProjectTasks,
  normalizePmTaskStatusList,
  redistributePmSubtasks,
  resolvePmTaskProjectId,
  resolvePmTaskStatusId,
  updatePmTask,
  type PmTaskStatusValue,
  type PmTaskSummary,
  type SubtaskPlanningAction,
} from './pmClient';
import { normalizePmMatchKey } from './linkCheckboxMatch';
import { markdownToPmDescriptionHtml, type MarkdownNoteRef } from './markdown';
import { snapshotRevision } from './notesGraph';
import { stripMarkdownToPlainText } from './plainText';
import logger from '../utils/logger';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function vaultNoteRefs(vaultId: number): Promise<MarkdownNoteRef[]> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT Id, Title, Path FROM Notes WHERE VaultId = ? AND DeletedAt IS NULL',
    [vaultId]
  );
  return rows.map((n) => ({
    id: Number(n.Id),
    title: String(n.Title),
    path: String(n.Path || ''),
  }));
}

/** HTML description for a note-level Planner task (full note body). */
async function noteLevelTaskDescription(
  vaultId: number,
  noteId: number,
  title: string,
  bodyMarkdown: string
): Promise<string> {
  const notes = await vaultNoteRefs(vaultId);
  const contentHtml = markdownToPmDescriptionHtml(bodyMarkdown, notes, noteId);
  if (contentHtml) return contentHtml;
  return `<p>Synapse note task for <strong>${escapeHtml(title)}</strong></p>`;
}

type PrioRow = { Id: number; IsDefault?: number };

function pickPriorityId(prioList: PrioRow[]): number | null {
  if (!prioList.length) return null;
  return Number((prioList.find((s) => Number(s.IsDefault) === 1) || prioList[0])?.Id) || null;
}

export function checkboxTextKey(noteId: number, text: string): string {
  return `${noteId}:${String(text || '').slice(0, 512).trim().toLowerCase()}`;
}

async function loadStatusAndPriority(
  pmUserId: number,
  organizationId: number
): Promise<{ statusList: PmTaskStatusValue[]; priorityId: number }> {
  const [statusRes, prioRes] = await Promise.all([
    fetchPmTaskStatuses(pmUserId, organizationId),
    fetchPmTaskPriorities(pmUserId, organizationId),
  ]);
  const statusList = normalizePmTaskStatusList(statusRes.data);
  const prioList =
    (prioRes.data as { priorities?: PrioRow[] }).priorities ||
    (Array.isArray(prioRes.data) ? (prioRes.data as PrioRow[]) : []);
  const priorityId = pickPriorityId(prioList);
  if (!priorityId) {
    throw Object.assign(new Error('Could not resolve PM task priority'), { status: 400 });
  }
  return { statusList, priorityId };
}

function taskNameForPm(box: NoteTaskCandidate, fallback: string): string {
  const raw = box.taskText ?? box.text;
  return (stripMarkdownToPlainText(raw) || fallback).slice(0, 512);
}

function estimateCreateFields(box: NoteTaskCandidate): {
  estimatedHours?: number;
  unscheduledWork?: boolean;
} {
  const out: { estimatedHours?: number; unscheduledWork?: boolean } = {};
  if (box.estimate?.estimatedHours != null && Number.isFinite(box.estimate.estimatedHours)) {
    out.estimatedHours = box.estimate.estimatedHours;
  }
  if (box.estimate?.unscheduledWork === true) out.unscheduledWork = true;
  return out;
}

/** Push name + estimate hours from a linked checkbox/YAML todo onto its Myelin task. */
async function syncLinkedCheckboxToPm(params: {
  pmUserId: number;
  taskId: number;
  box: NoteTaskCandidate;
  noteTitle: string;
}): Promise<boolean> {
  const estimateFields = estimateCreateFields(params.box);
  const body: {
    taskName: string;
    estimatedHours?: number | null;
    unscheduledWork?: boolean;
  } = {
    taskName: taskNameForPm(params.box, params.noteTitle),
  };
  if (estimateFields.estimatedHours != null) {
    // Myelin often mirrors story points from hours on create; keep estimate authoritative.
    body.estimatedHours = estimateFields.estimatedHours;
  } else if (estimateFields.unscheduledWork === true) {
    body.unscheduledWork = true;
  }
  const res = await updatePmTask(params.pmUserId, params.taskId, body);
  if (!res.ok) {
    logger.warn('Failed to sync linked checkbox to Myelin', {
      taskId: params.taskId,
      estimatedHours: body.estimatedHours ?? null,
      message: res.data?.message,
    });
    return false;
  }
  logger.info('Synced linked checkbox to Myelin', {
    taskId: params.taskId,
    estimatedHours: body.estimatedHours ?? null,
    taskName: body.taskName,
  });
  return true;
}

/**
 * After PUT hours on linked children, re-split parent allocations when the note
 * children's hours still sum to the parent pool (keep/distribute parents).
 */
async function maybeRedistributeSyncedChildren(params: {
  pmUserId: number;
  noteId: number;
  noteTitle: string;
  parentTaskId: number;
  candidates: NoteTaskCandidate[];
  links: LinkedRow[];
}): Promise<boolean> {
  const children: Array<{ taskId: number; estimatedHours: number }> = [];
  for (const box of params.candidates) {
    const existing = findExistingLink(params.noteId, box, params.links);
    if (!existing) continue;
    const hours = estimateCreateFields(box).estimatedHours;
    if (hours == null || !Number.isFinite(hours)) {
      // Missing hours → cannot redistribute against a fixed pool.
      return false;
    }
    children.push({ taskId: existing.PmTaskId, estimatedHours: hours });
  }
  if (children.length === 0) return false;

  const res = await redistributePmSubtasks(params.pmUserId, params.parentTaskId, children);
  if (!res.ok) {
    // Common when sum ≠ allocation pool — EstimatedHours PUTs still applied.
    logger.info('Skipped Myelin redistribute after hour sync', {
      parentTaskId: params.parentTaskId,
      noteId: params.noteId,
      childCount: children.length,
      message: res.data?.message,
    });
    return false;
  }
  logger.info('Redistributed Myelin child hours after sync', {
    parentTaskId: params.parentTaskId,
    noteId: params.noteId,
    childCount: children.length,
  });
  return true;
}

function statusIdForCandidate(
  statusList: PmTaskStatusValue[],
  box: NoteTaskCandidate
): number | null {
  return resolvePmTaskStatusId(statusList, {
    statusText: box.source === 'frontmatter' ? box.statusText : null,
    checked: box.checked,
  });
}

function pickTaskId(data: {
  taskId?: number;
  id?: number;
  data?: { Id?: number };
}): number | null {
  const id = data.taskId || data.id || data.data?.Id;
  return id != null ? Number(id) : null;
}

async function vaultDefaultSprintId(vaultId: number): Promise<number | null> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    'SELECT PmDefaultSprintId FROM Vaults WHERE Id = ? LIMIT 1',
    [vaultId]
  );
  const n = Number(rows[0]?.PmDefaultSprintId);
  return Number.isFinite(n) && n > 0 ? n : null;
}

type IndentStackEntry = { indent: number; pmTaskId: number | null };

/** Nearest linked ancestor in the indent stack, else the note-level task. */
export function resolveParentTaskId(
  stack: IndentStackEntry[],
  notePmTaskId: number | null
): number | null {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].pmTaskId) return stack[i].pmTaskId;
  }
  return notePmTaskId;
}

export function pushIndentStack(stack: IndentStackEntry[], indent: number, pmTaskId: number | null) {
  while (stack.length && stack[stack.length - 1].indent >= indent) {
    stack.pop();
  }
  stack.push({ indent, pmTaskId });
}

export type RemovedSubtaskAction = 'delete' | 'detach';

export type RemovedSubtaskInfo = {
  taskId: number;
  taskName: string;
};

export type PushMissingResult = {
  created: number;
  updated: number;
  deleted: number;
  detached: number;
  skipped: number;
  failed: number;
  errors: Array<{ noteId: number; noteTitle: string; index: number; message: string }>;
  createdTaskIds: number[];
  /** Present when a single note was processed — editor should apply markers. */
  bodyMarkdown?: string;
};

export type PushProgress = {
  phase: 'prepare' | 'create';
  done: number;
  total: number;
  created: number;
  failed: number;
  skipped: number;
  label?: string;
};

export type PushNoteTaskResult = {
  pmTaskId: number;
  openUrl: string;
  alreadyLinked: boolean;
};

/** Create (or return existing) PM task for the whole note. */
export async function pushNoteAsPmTask(params: {
  vaultId: number;
  noteId: number;
  pmUserId: number;
  projectId: number;
  organizationId: number;
}): Promise<PushNoteTaskResult> {
  const [notes] = await pool.execute<RowDataPacket[]>(
    'SELECT Id, Title, Path, BodyMarkdown, Visibility, PmTaskId FROM Notes WHERE Id = ? AND VaultId = ? AND DeletedAt IS NULL',
    [params.noteId, params.vaultId]
  );
  if (!notes.length) {
    throw Object.assign(new Error('Note not found'), { status: 404 });
  }
  const note = notes[0];
  const existing = note.PmTaskId != null ? Number(note.PmTaskId) : null;
  if (existing) {
    const projectTaskIds = await loadProjectTaskIdSet(params.pmUserId, params.projectId);
    if (projectTaskIds == null || projectTaskIds.has(existing)) {
      return {
        pmTaskId: existing,
        openUrl: buildPmTaskOpenUrl(params.projectId, existing),
        alreadyLinked: true,
      };
    }
    await pool.execute(
      `UPDATE Notes SET PmTaskId = NULL, PmProjectId = NULL, PmTaskLinkedAt = NULL
       WHERE Id = ?`,
      [params.noteId]
    );
    logger.info('Cleared stale note-level PM link before recreate', {
      noteId: params.noteId,
      pmTaskId: existing,
    });
  }

  const { statusList, priorityId } = await loadStatusAndPriority(
    params.pmUserId,
    params.organizationId
  );
  const statusId = resolvePmTaskStatusId(statusList, { checked: false });
  if (!statusId) {
    throw Object.assign(new Error('Could not resolve PM task status'), { status: 400 });
  }

  const title = stripMarkdownToPlainText(String(note.Title)) || String(note.Title);
  const synapseNoteUrl = buildSynapseNoteUrl(params.vaultId, params.noteId);
  const description = await noteLevelTaskDescription(
    params.vaultId,
    params.noteId,
    String(note.Title),
    String(note.BodyMarkdown || '')
  );
  const sprintId = await vaultDefaultSprintId(params.vaultId);
  const created = await createPmTask(params.pmUserId, {
    projectId: params.projectId,
    taskName: title.slice(0, 512),
    description,
    status: statusId,
    priority: priorityId,
    synapseVaultId: params.vaultId,
    synapseNoteId: params.noteId,
    synapseNoteUrl,
    sprintId,
  });
  if (!created.ok) {
    throw Object.assign(new Error(created.data.message || 'Failed to create PM task'), {
      status: created.status,
    });
  }
  const taskId = pickTaskId(created.data);
  if (!taskId) {
    throw Object.assign(new Error('PM did not return task id'), { status: 500 });
  }

  await pool.execute(
    `UPDATE Notes SET PmTaskId = ?, PmProjectId = ?, PmTaskLinkedAt = CURRENT_TIMESTAMP
     WHERE Id = ? AND VaultId = ?`,
    [taskId, params.projectId, params.noteId, params.vaultId]
  );

  return {
    pmTaskId: taskId,
    openUrl: buildPmTaskOpenUrl(params.projectId, taskId),
    alreadyLinked: false,
  };
}

type LinkedRow = { MarkerId: string; Text: string; PmTaskId: number };

async function linkRowsForNote(noteId: number): Promise<LinkedRow[]> {
  const [links] = await pool.execute<RowDataPacket[]>(
    `SELECT MarkerId, Text, PmTaskId FROM NoteCheckboxTasks
     WHERE NoteId = ? AND PmTaskId IS NOT NULL`,
    [noteId]
  );
  return links.map((l) => ({
    MarkerId: String(l.MarkerId),
    Text: String(l.Text || ''),
    PmTaskId: Number(l.PmTaskId),
  }));
}

async function loadProjectTaskIdSet(
  userId: number,
  projectId: number
): Promise<Set<number> | null> {
  const res = await fetchPmProjectTasks(userId, projectId);
  if (!res.ok) return null;
  const tasks =
    (res.data as { tasks?: Array<{ Id?: number }> }).tasks ||
    (Array.isArray(res.data) ? (res.data as Array<{ Id?: number }>) : []);
  const ids = new Set<number>();
  for (const t of tasks) {
    const id = Number(t.Id);
    if (Number.isFinite(id) && id > 0) ids.add(id);
  }
  return ids;
}

export async function clearCheckboxPmLink(noteId: number, markerId: string): Promise<void> {
  await pool.execute(
    `UPDATE NoteCheckboxTasks
     SET PmTaskId = NULL, PmProjectId = NULL, PmTaskLinkedAt = NULL
     WHERE NoteId = ? AND MarkerId = ?`,
    [noteId, markerId]
  );
}

async function clearCheckboxPmLinksByTaskIds(noteId: number, taskIds: number[]): Promise<void> {
  if (!taskIds.length) return;
  const placeholders = taskIds.map(() => '?').join(',');
  await pool.execute(
    `UPDATE NoteCheckboxTasks
     SET PmTaskId = NULL, PmProjectId = NULL, PmTaskLinkedAt = NULL
     WHERE NoteId = ? AND PmTaskId IN (${placeholders})`,
    [noteId, ...taskIds]
  );
}

/**
 * Myelin children of the note task that still look Synapse-owned but no longer
 * match a checkbox/YAML todo present in the note body (after relink).
 */
function findRemovedNoteSubtasks(params: {
  noteId: number;
  notePmTaskId: number;
  candidates: NoteTaskCandidate[];
  links: LinkedRow[];
  projectTasks: PmTaskSummary[];
}): RemovedSubtaskInfo[] {
  const keptPmIds = new Set<number>();
  for (const box of params.candidates) {
    const existing = findExistingLink(params.noteId, box, params.links);
    if (existing) keptPmIds.add(existing.PmTaskId);
  }

  const linkByTaskId = new Map(params.links.map((l) => [l.PmTaskId, l]));
  const removed = new Map<number, string>();

  for (const t of params.projectTasks) {
    const id = Number(t.Id);
    if (!Number.isFinite(id) || id <= 0) continue;
    if (id === params.notePmTaskId) continue;
    if (Number(t.ParentTaskId) !== params.notePmTaskId) continue;
    if (keptPmIds.has(id)) continue;
    const fromThisNote =
      Number(t.SynapseNoteId) === params.noteId || linkByTaskId.has(id);
    if (!fromThisNote) continue;
    removed.set(
      id,
      String(t.TaskName || linkByTaskId.get(id)?.Text || `#${id}`).slice(0, 200)
    );
  }

  for (const link of params.links) {
    if (keptPmIds.has(link.PmTaskId)) continue;
    if (removed.has(link.PmTaskId)) continue;
    const stillInBody = params.candidates.some(
      (box) =>
        (box.markerId && box.markerId === link.MarkerId) ||
        checkboxTextKey(params.noteId, box.text) ===
          checkboxTextKey(params.noteId, link.Text)
    );
    if (stillInBody) continue;
    const t = params.projectTasks.find((row) => Number(row.Id) === link.PmTaskId);
    removed.set(link.PmTaskId, String(t?.TaskName || link.Text || `#${link.PmTaskId}`).slice(0, 200));
  }

  return [...removed.entries()].map(([taskId, taskName]) => ({ taskId, taskName }));
}

async function applyRemovedNoteSubtasks(params: {
  pmUserId: number;
  noteId: number;
  action: RemovedSubtaskAction;
  removed: RemovedSubtaskInfo[];
}): Promise<{ deleted: number; detached: number; failed: number; errors: PushMissingResult['errors'] }> {
  let deleted = 0;
  let detached = 0;
  let failed = 0;
  const errors: PushMissingResult['errors'] = [];
  const clearedIds: number[] = [];

  for (const item of params.removed) {
    if (params.action === 'delete') {
      const res = await deletePmTask(params.pmUserId, item.taskId, { deleteSubtasks: true });
      if (!res.ok) {
        failed += 1;
        errors.push({
          noteId: params.noteId,
          noteTitle: '',
          index: -1,
          message: res.data.message || `Could not delete Myelin task #${item.taskId}`,
        });
        continue;
      }
      deleted += 1;
      clearedIds.push(item.taskId);
    } else {
      const res = await updatePmTask(params.pmUserId, item.taskId, {
        parentTaskId: null,
        clearSynapseLink: true,
      });
      if (!res.ok) {
        failed += 1;
        errors.push({
          noteId: params.noteId,
          noteTitle: '',
          index: -1,
          message: res.data.message || `Could not detach Myelin task #${item.taskId}`,
        });
        continue;
      }
      detached += 1;
      clearedIds.push(item.taskId);
    }
  }

  await clearCheckboxPmLinksByTaskIds(params.noteId, clearedIds);
  return { deleted, detached, failed, errors };
}

function findExistingLink(
  noteId: number,
  box: { markerId: string | null; text: string },
  links: LinkedRow[]
): LinkedRow | null {
  if (box.markerId) {
    const byMarker = links.find((l) => l.MarkerId === box.markerId);
    if (byMarker) return byMarker;
  }
  const key = checkboxTextKey(noteId, box.text);
  return links.find((l) => checkboxTextKey(noteId, l.Text) === key) || null;
}

export async function persistCheckboxLink(params: {
  noteId: number;
  markerId: string;
  text: string;
  checked: boolean;
  taskId: number;
  projectId: number;
}) {
  await pool.execute(
    `INSERT INTO NoteCheckboxTasks (NoteId, MarkerId, Text, Checked, PmTaskId, PmProjectId, PmTaskLinkedAt)
     VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON DUPLICATE KEY UPDATE
       Text = VALUES(Text),
       Checked = VALUES(Checked),
       PmTaskId = VALUES(PmTaskId),
       PmProjectId = VALUES(PmProjectId),
       PmTaskLinkedAt = CURRENT_TIMESTAMP`,
    [
      params.noteId,
      params.markerId,
      params.text.slice(0, 512),
      params.checked ? 1 : 0,
      params.taskId,
      params.projectId,
    ]
  );
}

/**
 * Re-attach Synapse checkbox rows to existing Myelin children of the note task
 * (by marker, then by normalized name). Also recovers orphaned top-level tasks
 * that were created with this note's Synapse refs but without ParentTaskId.
 */
async function relinkCheckboxesToNoteChildren(params: {
  noteId: number;
  noteTitle: string;
  notePmTaskId: number;
  projectId: number;
  candidates: NoteTaskCandidate[];
  projectTasks: PmTaskSummary[];
}): Promise<{ linked: number; childCount: number }> {
  const children = params.projectTasks.filter(
    (t) => Number(t.ParentTaskId) === params.notePmTaskId
  );
  const orphans = params.projectTasks.filter((t) => {
    if (Number(t.Id) === params.notePmTaskId) return false;
    if (Number(t.ParentTaskId) === params.notePmTaskId) return false;
    if (Number(t.SynapseNoteId) !== params.noteId) return false;
    return true;
  });
  const poolTasks = [...children, ...orphans];
  const childCount = children.length;
  if (!poolTasks.length) return { linked: 0, childCount };

  const links = await linkRowsForNote(params.noteId);
  const used = new Set(links.map((l) => l.PmTaskId));
  let linked = 0;

  for (const box of params.candidates) {
    const markerId = box.markerId;
    if (!markerId) continue;
    if (findExistingLink(params.noteId, box, links)) continue;

    const byMarker = poolTasks.find(
      (t) =>
        !used.has(Number(t.Id)) &&
        t.SynapseMarkerId != null &&
        String(t.SynapseMarkerId) === markerId
    );
    const nameKey = normalizePmMatchKey(taskNameForPm(box, params.noteTitle));
    const byName =
      byMarker ||
      (nameKey
        ? poolTasks.find(
            (t) =>
              !used.has(Number(t.Id)) &&
              normalizePmMatchKey(String(t.TaskName || '')) === nameKey
          )
        : undefined);
    const match = byName;
    if (!match) continue;

    const taskId = Number(match.Id);
    await persistCheckboxLink({
      noteId: params.noteId,
      markerId,
      text: box.text,
      checked: box.checked,
      taskId,
      projectId: params.projectId,
    });
    // If this was an orphan top-level create, leave ParentTaskId fix to Myelin UI for now —
    // Synapse only restores the NoteCheckboxTasks link so we stop re-creating.
    used.add(taskId);
    links.push({ MarkerId: markerId, Text: box.text, PmTaskId: taskId });
    linked += 1;
  }

  if (linked > 0) {
    logger.info('Relinked note checkboxes to existing Myelin children/orphans', {
      noteId: params.noteId,
      notePmTaskId: params.notePmTaskId,
      linked,
      childCount,
      orphanCandidates: orphans.length,
    });
  }
  return { linked, childCount };
}

/**
 * After relink: require delete/detach for Synapse-owned note children missing from the body.
 */
async function reconcileRemovedNoteSubtasks(params: {
  noteId: number;
  noteTitle: string;
  notePmTaskId: number;
  pmUserId: number;
  candidates: NoteTaskCandidate[];
  projectTasks: PmTaskSummary[];
  removedSubtaskAction?: RemovedSubtaskAction;
  result: PushMissingResult;
}): Promise<void> {
  const links = await linkRowsForNote(params.noteId);
  const removed = findRemovedNoteSubtasks({
    noteId: params.noteId,
    notePmTaskId: params.notePmTaskId,
    candidates: params.candidates,
    links,
    projectTasks: params.projectTasks,
  });
  if (!removed.length) return;

  if (!params.removedSubtaskAction) {
    throw Object.assign(
      new Error(
        'Some Myelin subtasks are no longer in this note. Choose whether to delete them or detach them from the note task.'
      ),
      {
        status: 409,
        code: 'REMOVED_SUBTASKS_CHOICE_REQUIRED',
        data: { removed, count: removed.length },
      }
    );
  }

  const applied = await applyRemovedNoteSubtasks({
    pmUserId: params.pmUserId,
    noteId: params.noteId,
    action: params.removedSubtaskAction,
    removed,
  });
  params.result.deleted += applied.deleted;
  params.result.detached += applied.detached;
  params.result.failed += applied.failed;
  for (const err of applied.errors) {
    params.result.errors.push({
      ...err,
      noteTitle: err.noteTitle || params.noteTitle,
    });
  }
  logger.info('Reconciled removed note subtasks in Myelin', {
    noteId: params.noteId,
    notePmTaskId: params.notePmTaskId,
    action: params.removedSubtaskAction,
    deleted: applied.deleted,
    detached: applied.detached,
    failed: applied.failed,
  });
}

/**
 * Prefer the Myelin project of the note-level parent task over the vault default.
 * Creating children with the vault project while ParentTaskId lives elsewhere orphans them in Myelin.
 */
async function resolveNotePushProjectId(params: {
  pmUserId: number;
  noteId: number;
  notePmTaskId: number | null;
  notePmProjectId: number | null;
  vaultProjectId: number;
}): Promise<number> {
  if (params.notePmTaskId) {
    const fromParent = await resolvePmTaskProjectId(params.pmUserId, params.notePmTaskId);
    if (fromParent) {
      if (fromParent !== params.vaultProjectId) {
        logger.warn('Note parent Myelin task is in a different project than the vault; using parent project', {
          noteId: params.noteId,
          notePmTaskId: params.notePmTaskId,
          parentProjectId: fromParent,
          vaultProjectId: params.vaultProjectId,
        });
      }
      if (params.notePmProjectId !== fromParent) {
        await pool.execute('UPDATE Notes SET PmProjectId = ? WHERE Id = ?', [
          fromParent,
          params.noteId,
        ]);
      }
      return fromParent;
    }
  }
  if (params.notePmProjectId && params.notePmProjectId > 0) {
    return params.notePmProjectId;
  }
  return params.vaultProjectId;
}

/**
 * Ensure markers, then create missing PM tasks for one note in document order
 * so nested checkboxes become Planner subtasks (parentTaskId).
 */
export async function pushMissingCheckboxTasksForNote(params: {
  vaultId: number;
  noteId: number;
  noteTitle: string;
  notePath: string;
  noteVisibility: string | null;
  bodyMarkdown: string;
  notePmTaskId: number | null;
  /** Stored Notes.PmProjectId when known (may differ from vault project). */
  notePmProjectId?: number | null;
  pmUserId: number;
  projectId: number;
  statusList: PmTaskStatusValue[];
  priorityId: number;
  /** When set, stale Synapse links (PM task deleted) are cleared and recreated. */
  projectTaskIds?: Set<number> | null;
  /**
   * Required when Myelin returns SUBTASK_PLANNING_CHOICE_REQUIRED for nested creates
   * (planned / budgeted parent). Uses POST /api/tasks/{parent}/subtasks/batch.
   */
  subtaskPlanningAction?: SubtaskPlanningAction;
  /**
   * When Myelin children of the note task no longer exist in the note, required to
   * either delete them or detach them from the parent. Without it → 409.
   */
  removedSubtaskAction?: RemovedSubtaskAction;
  onItem?: (label: string) => void | Promise<void>;
}): Promise<PushMissingResult & { bodyMarkdown: string }> {
  const result: PushMissingResult = {
    created: 0,
    updated: 0,
    deleted: 0,
    detached: 0,
    skipped: 0,
    failed: 0,
    errors: [],
    createdTaskIds: [],
  };

  const projectId = await resolveNotePushProjectId({
    pmUserId: params.pmUserId,
    noteId: params.noteId,
    notePmTaskId: params.notePmTaskId,
    notePmProjectId: params.notePmProjectId ?? null,
    vaultProjectId: params.projectId,
  });
  // Always load ids from the project we will create into (not the vault default alone).
  const projectTaskIds =
    projectId === params.projectId && params.projectTaskIds != null
      ? params.projectTaskIds
      : await loadProjectTaskIdSet(params.pmUserId, projectId);

  let body = params.bodyMarkdown;
  let bodyChanged = false;

  const ensuredFm = ensureFrontmatterTodoIds(body);
  if (ensuredFm.changed) {
    body = ensuredFm.markdown;
    bodyChanged = true;
  }

  let boxes = parseCheckboxes(body);
  for (const box of boxes) {
    if (box.markerId) continue;
    const ensured = ensureCheckboxMarker(body, box.index);
    if (!ensured) {
      result.failed += 1;
      result.errors.push({
        noteId: params.noteId,
        noteTitle: params.noteTitle,
        index: box.index,
        message: 'Could not attach checkbox marker',
      });
      continue;
    }
    body = ensured.markdown;
    bodyChanged = true;
  }
  if (bodyChanged) {
    await pool.execute('UPDATE Notes SET BodyMarkdown = ? WHERE Id = ?', [body, params.noteId]);
    await snapshotRevision(params.noteId, params.pmUserId, {
      title: params.noteTitle,
      path: params.notePath,
      bodyMarkdown: body,
      frontmatterJson: null,
      visibility: params.noteVisibility,
    });
  }

  const candidates = listNoteTaskCandidates(body);
  const synapseNoteUrl = buildSynapseNoteUrl(params.vaultId, params.noteId);
  /** Stack sentinel: this checkbox is queued for create this wave (children must wait). */
  const PENDING_CREATE = -1;

  type PendingSubtask = {
    box: NoteTaskCandidate;
    markerId: string;
    statusId: number;
    estimateFields: { estimatedHours?: number; unscheduledWork?: boolean };
    description: string;
  };

  const resolveBatchParent = (
    stack: IndentStackEntry[],
    notePmTaskId: number | null
  ): number | null | 'wait' => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const id = stack[i].pmTaskId;
      if (id === PENDING_CREATE) return 'wait';
      if (id) return id;
    }
    return notePmTaskId;
  };

  /**
   * Myelin keep/distribute require ALL new siblings in one POST …/subtasks/batch
   * so child hours can sum to the allocation pool. Create in waves when nesting.
   *
   * Append (parent already has children): do NOT use batch+keep — Myelin wrongly
   * requires the new batch alone to sum to the full allocation pool. Sync hours via
   * PUT and create missing children with POST /api/tasks instead (fall through).
   */
  let appendExistingChildren = false;
  if (params.notePmTaskId) {
    const res = await fetchPmProjectTasks(params.pmUserId, projectId);
    if (res.ok) {
      const projectTasks = normalizePmProjectTasks(res.data);
      const relinked = await relinkCheckboxesToNoteChildren({
        noteId: params.noteId,
        noteTitle: params.noteTitle,
        notePmTaskId: params.notePmTaskId,
        projectId: projectId,
        candidates,
        projectTasks,
      });
      result.skipped += relinked.linked;
      await reconcileRemovedNoteSubtasks({
        noteId: params.noteId,
        noteTitle: params.noteTitle,
        notePmTaskId: params.notePmTaskId,
        pmUserId: params.pmUserId,
        candidates,
        projectTasks,
        removedSubtaskAction: params.removedSubtaskAction,
        result,
      });
      appendExistingChildren = relinked.childCount > 0;
      for (const t of projectTasks) {
        const id = Number(t.Id);
        if (Number.isFinite(id) && id > 0) projectTaskIds?.add(id);
      }
    }
  }

  if (params.subtaskPlanningAction && !appendExistingChildren) {
    let action = params.subtaskPlanningAction;
    const sprintId = await vaultDefaultSprintId(params.vaultId);
    // Snapshot of project tasks + ids created in this run. Without the latter, wave 2+
    // would treat brand-new PM ids as "stale", clear Synapse links, and recreate forever.
    const knownPmTaskIds =
      projectTaskIds != null ? new Set(projectTaskIds) : null;

    let wave = 0;
    while (wave++ < 32) {
      const links = await linkRowsForNote(params.noteId);
      const stack: IndentStackEntry[] = [];
      const byParent = new Map<number, PendingSubtask[]>();
      let createdThisWave = 0;

      for (const box of candidates) {
        const markerId = box.markerId;
        if (!markerId) {
          if (wave === 1) {
            result.failed += 1;
            result.errors.push({
              noteId: params.noteId,
              noteTitle: params.noteTitle,
              index: box.index,
              message:
                box.source === 'frontmatter'
                  ? 'Frontmatter todo missing id'
                  : 'Checkbox missing marker',
            });
          }
          continue;
        }

        while (stack.length && stack[stack.length - 1].indent >= box.indent) {
          stack.pop();
        }

        const existing = findExistingLink(params.noteId, box, links);
        if (box.checked && !existing) {
          if (wave === 1) result.skipped += 1;
          stack.push({ indent: box.indent, pmTaskId: null });
          continue;
        }
        if (existing) {
          const stale =
            knownPmTaskIds != null && !knownPmTaskIds.has(existing.PmTaskId);
          if (stale) {
            await clearCheckboxPmLink(params.noteId, existing.MarkerId);
            const idx = links.findIndex((l) => l.MarkerId === existing.MarkerId);
            if (idx >= 0) links.splice(idx, 1);
          } else {
            if (existing.MarkerId !== markerId) {
              await persistCheckboxLink({
                noteId: params.noteId,
                markerId,
                text: box.text,
                checked: box.checked,
                taskId: existing.PmTaskId,
                projectId: projectId,
              });
              await clearCheckboxPmLink(params.noteId, existing.MarkerId);
              const idx = links.findIndex((l) => l.MarkerId === existing.MarkerId);
              if (idx >= 0) links.splice(idx, 1);
              links.push({
                MarkerId: markerId,
                Text: box.text,
                PmTaskId: existing.PmTaskId,
              });
            }
            if (wave === 1) {
              await persistCheckboxLink({
                noteId: params.noteId,
                markerId,
                text: box.text,
                checked: box.checked,
                taskId: existing.PmTaskId,
                projectId: projectId,
              });
              const synced = await syncLinkedCheckboxToPm({
                pmUserId: params.pmUserId,
                taskId: existing.PmTaskId,
                box,
                noteTitle: params.noteTitle,
              });
              if (synced) result.updated += 1;
              else {
                result.failed += 1;
                result.errors.push({
                  noteId: params.noteId,
                  noteTitle: params.noteTitle,
                  index: box.index,
                  message: 'Could not sync hours/name to Myelin for linked checkbox',
                });
              }
            }
            stack.push({ indent: box.indent, pmTaskId: existing.PmTaskId });
            continue;
          }
        }

        const parentTaskId = resolveBatchParent(stack, params.notePmTaskId);
        if (parentTaskId === 'wait') {
          stack.push({ indent: box.indent, pmTaskId: PENDING_CREATE });
          continue;
        }
        if (!parentTaskId) {
          // Never create top-level orphans when syncing under a note task — that buried
          // unfindable vault tasks. Skip until the note-level parent exists.
          if (params.notePmTaskId) {
            result.failed += 1;
            result.errors.push({
              noteId: params.noteId,
              noteTitle: params.noteTitle,
              index: box.index,
              message: 'Could not resolve parent Myelin task for checkbox (nested under a pending parent?)',
            });
            stack.push({ indent: box.indent, pmTaskId: null });
            continue;
          }
          result.failed += 1;
          result.errors.push({
            noteId: params.noteId,
            noteTitle: params.noteTitle,
            index: box.index,
            message: 'Link or create the note-level Myelin task before creating checkbox subtasks',
          });
          stack.push({ indent: box.indent, pmTaskId: null });
          continue;
        }

        const statusId = statusIdForCandidate(params.statusList, box);
        if (!statusId) {
          result.failed += 1;
          result.errors.push({
            noteId: params.noteId,
            noteTitle: params.noteTitle,
            index: box.index,
            message: 'Could not resolve PM task status',
          });
          stack.push({ indent: box.indent, pmTaskId: null });
          continue;
        }

        const estimateFields = estimateCreateFields(box);
        if (
          action === 'distribute' &&
          (estimateFields.estimatedHours == null || !Number.isFinite(estimateFields.estimatedHours))
        ) {
          throw Object.assign(
            new Error(
              'Distribute requires estimate hours on each checkbox. Set hours on the note tasks, then retry.'
            ),
            { status: 400, code: 'SUBTASK_HOURS_MISMATCH' }
          );
        }

        const description =
          box.source === 'frontmatter'
            ? `<p>From Synapse note <strong>${params.noteTitle}</strong> (YAML todo)</p>`
            : `<p>From Synapse note <strong>${params.noteTitle}</strong></p>`;
        const list = byParent.get(parentTaskId) || [];
        list.push({ box, markerId, statusId, estimateFields, description });
        byParent.set(parentTaskId, list);
        stack.push({ indent: box.indent, pmTaskId: PENDING_CREATE });
      }

      if (byParent.size === 0) {
        // Nothing left to batch (nested waits resolve on later waves only if parents were created).
        if (createdThisWave === 0) break;
        continue;
      }

      for (const [parentTaskId, pending] of byParent) {
        for (const item of pending) {
          await params.onItem?.(item.box.text.slice(0, 80) || params.noteTitle);
        }
        const batchBody = {
          subtasks: pending.map((item) => ({
            taskName: taskNameForPm(item.box, params.noteTitle),
            description: item.description,
            status: item.statusId,
            priority: params.priorityId,
            estimatedHours: item.estimateFields.estimatedHours ?? null,
            synapseVaultId: params.vaultId,
            synapseNoteId: params.noteId,
            synapseMarkerId: item.markerId,
            synapseNoteUrl,
          })),
          sprintId,
        };
        let batch = await createPmSubtasksBatch(params.pmUserId, parentTaskId, {
          subtaskPlanningAction: action,
          ...batchBody,
        });
        // Parent already has children — Myelin rejects distribute; retry as keep (maps to fixed/rollup).
        if (
          !batch.ok &&
          (batch.data as { code?: string }).code === 'DISTRIBUTE_REQUIRES_REDISTRIBUTE'
        ) {
          action = 'keep';
          batch = await createPmSubtasksBatch(params.pmUserId, parentTaskId, {
            subtaskPlanningAction: 'keep',
            ...batchBody,
          });
        }
        if (!batch.ok) {
          const code = (batch.data as { code?: string }).code;
          const data = (batch.data as { data?: unknown }).data;
          throw Object.assign(new Error(batch.data.message || 'Failed to create PM subtasks'), {
            status: batch.status || 502,
            code,
            data,
          });
        }
        const children = batch.data.data?.children || [];
        for (let i = 0; i < pending.length; i++) {
          const item = pending[i];
          const taskId = Number(children[i]?.Id) || null;
          if (!taskId) {
            result.failed += 1;
            result.errors.push({
              noteId: params.noteId,
              noteTitle: params.noteTitle,
              index: item.box.index,
              message: 'PM did not return task id for batched subtask',
            });
            continue;
          }
          await persistCheckboxLink({
            noteId: params.noteId,
            markerId: item.markerId,
            text: item.box.text,
            checked: item.box.checked,
            taskId,
            projectId: projectId,
          });
          knownPmTaskIds?.add(taskId);
          result.created += 1;
          result.createdTaskIds.push(taskId);
          createdThisWave += 1;
        }
      }
    }

    return { ...result, bodyMarkdown: body };
  }

  // Relink + removed-subtask reconcile already ran above when notePmTaskId is set.
  const links = await linkRowsForNote(params.noteId);
  const stack: IndentStackEntry[] = [];

  for (const box of candidates) {
    const markerId = box.markerId;
    if (!markerId) {
      result.failed += 1;
      result.errors.push({
        noteId: params.noteId,
        noteTitle: params.noteTitle,
        index: box.index,
        message:
          box.source === 'frontmatter'
            ? 'Frontmatter todo missing id'
            : 'Checkbox missing marker',
      });
      continue;
    }

    while (stack.length && stack[stack.length - 1].indent >= box.indent) {
      stack.pop();
    }
    const parentTaskId = resolveParentTaskId(stack, params.notePmTaskId);

    const existing = findExistingLink(params.noteId, box, links);
    // Skip already-done Synapse checkboxes when creating Myelin tasks (keep existing links).
    if (box.checked && !existing) {
      result.skipped += 1;
      stack.push({ indent: box.indent, pmTaskId: null });
      continue;
    }
    if (existing) {
      const stale =
        projectTaskIds != null && !projectTaskIds.has(existing.PmTaskId);
      if (stale) {
        await clearCheckboxPmLink(params.noteId, existing.MarkerId);
        const idx = links.findIndex((l) => l.MarkerId === existing.MarkerId);
        if (idx >= 0) links.splice(idx, 1);
      } else {
        if (existing.MarkerId !== markerId) {
          await persistCheckboxLink({
            noteId: params.noteId,
            markerId,
            text: box.text,
            checked: box.checked,
            taskId: existing.PmTaskId,
            projectId: projectId,
          });
          await clearCheckboxPmLink(params.noteId, existing.MarkerId);
          const idx = links.findIndex((l) => l.MarkerId === existing.MarkerId);
          if (idx >= 0) links.splice(idx, 1);
          links.push({
            MarkerId: markerId,
            Text: box.text,
            PmTaskId: existing.PmTaskId,
          });
        }
        // Keep stored label in sync so later text-key matches survive hour edits.
        await persistCheckboxLink({
          noteId: params.noteId,
          markerId,
          text: box.text,
          checked: box.checked,
          taskId: existing.PmTaskId,
          projectId: projectId,
        });
        const synced = await syncLinkedCheckboxToPm({
          pmUserId: params.pmUserId,
          taskId: existing.PmTaskId,
          box,
          noteTitle: params.noteTitle,
        });
        if (synced) result.updated += 1;
        else {
          result.failed += 1;
          result.errors.push({
            noteId: params.noteId,
            noteTitle: params.noteTitle,
            index: box.index,
            message: 'Could not sync hours/name to Myelin for linked checkbox',
          });
        }
        stack.push({ indent: box.indent, pmTaskId: existing.PmTaskId });
        continue;
      }
    }

    const statusId = statusIdForCandidate(params.statusList, box);
    if (!statusId) {
      result.failed += 1;
      result.errors.push({
        noteId: params.noteId,
        noteTitle: params.noteTitle,
        index: box.index,
        message: 'Could not resolve PM task status',
      });
      stack.push({ indent: box.indent, pmTaskId: null });
      continue;
    }

    await params.onItem?.(box.text.slice(0, 80) || params.noteTitle);

    const sprintId = await vaultDefaultSprintId(params.vaultId);
    const estimateFields = estimateCreateFields(box);
    const description =
      box.source === 'frontmatter'
        ? `<p>From Synapse note <strong>${params.noteTitle}</strong> (YAML todo)</p>`
        : `<p>From Synapse note <strong>${params.noteTitle}</strong></p>`;

    const created = await createPmTask(params.pmUserId, {
      projectId: projectId,
      taskName: taskNameForPm(box, params.noteTitle),
      description,
      status: statusId,
      priority: params.priorityId,
      parentTaskId: parentTaskId || undefined,
      ...estimateFields,
      synapseVaultId: params.vaultId,
      synapseNoteId: params.noteId,
      synapseMarkerId: markerId,
      synapseNoteUrl,
      sprintId,
    });

    if (!created.ok) {
      const code = (created.data as { code?: string }).code;
      const data = (created.data as { data?: unknown }).data;
      if (code === 'SUBTASK_PLANNING_CHOICE_REQUIRED') {
        throw Object.assign(
          new Error(
            created.data.message ||
              'This parent task is planned or budgeted. Choose how to add subtasks.'
          ),
          {
            status: created.status || 409,
            code,
            data,
          }
        );
      }
      result.failed += 1;
      result.errors.push({
        noteId: params.noteId,
        noteTitle: params.noteTitle,
        index: box.index,
        message: created.data.message || 'Failed to create PM task',
      });
      logger.warn('Checkbox push failed', {
        noteId: params.noteId,
        message: created.data.message,
      });
      stack.push({ indent: box.indent, pmTaskId: null });
      continue;
    }

    const taskId = pickTaskId(created.data);
    if (!taskId) {
      result.failed += 1;
      result.errors.push({
        noteId: params.noteId,
        noteTitle: params.noteTitle,
        index: box.index,
        message: 'PM did not return task id',
      });
      stack.push({ indent: box.indent, pmTaskId: null });
      continue;
    }

    await persistCheckboxLink({
      noteId: params.noteId,
      markerId,
      text: box.text,
      checked: box.checked,
      taskId,
      projectId: projectId,
    });
    links.push({ MarkerId: markerId, Text: box.text, PmTaskId: taskId });
    result.created += 1;
    result.createdTaskIds.push(taskId);
    stack.push({ indent: box.indent, pmTaskId: taskId });
  }

  if (params.notePmTaskId && result.updated > 0) {
    const linksAfter = await linkRowsForNote(params.noteId);
    await maybeRedistributeSyncedChildren({
      pmUserId: params.pmUserId,
      noteId: params.noteId,
      noteTitle: params.noteTitle,
      parentTaskId: params.notePmTaskId,
      candidates,
      links: linksAfter,
    });
  }

  return { ...result, bodyMarkdown: body };
}

/**
 * Create PM tasks for every vault checkbox that is not yet linked.
 * Nested checkboxes become subtasks; top-level checkboxes nest under the note task when linked.
 */
export async function pushMissingCheckboxTasks(params: {
  vaultId: number;
  pmUserId: number;
  projectId: number;
  organizationId: number;
  /** When set, only this note is processed */
  noteId?: number;
  /** Forwarded to note pushes when parents are planned/budgeted. */
  subtaskPlanningAction?: SubtaskPlanningAction;
  /** Note-scoped only: delete or detach Myelin children removed from the note. */
  removedSubtaskAction?: RemovedSubtaskAction;
  onProgress?: (p: PushProgress) => void | Promise<void>;
}): Promise<PushMissingResult> {
  const report = async (p: PushProgress) => {
    await params.onProgress?.(p);
  };

  await report({
    phase: 'prepare',
    done: 0,
    total: 0,
    created: 0,
    failed: 0,
    skipped: 0,
    label: 'Resolving status & priorities…',
  });

  const { statusList, priorityId } = await loadStatusAndPriority(
    params.pmUserId,
    params.organizationId
  );

  const noteSql = params.noteId
    ? 'SELECT Id, Title, Path, BodyMarkdown, Visibility, PmTaskId, PmProjectId FROM Notes WHERE VaultId = ? AND Id = ? AND DeletedAt IS NULL'
    : 'SELECT Id, Title, Path, BodyMarkdown, Visibility, PmTaskId, PmProjectId FROM Notes WHERE VaultId = ? AND DeletedAt IS NULL ORDER BY Path ASC';
  const noteParams = params.noteId ? [params.vaultId, params.noteId] : [params.vaultId];
  const [notes] = await pool.execute<RowDataPacket[]>(noteSql, noteParams);

  const result: PushMissingResult = {
    created: 0,
    updated: 0,
    deleted: 0,
    detached: 0,
    skipped: 0,
    failed: 0,
    errors: [],
    createdTaskIds: [],
  };

  const noteTotal = notes.length;
  await report({
    phase: 'prepare',
    done: 0,
    total: noteTotal,
    created: 0,
    failed: 0,
    skipped: 0,
    label: `Scanning ${noteTotal} note${noteTotal === 1 ? '' : 's'}…`,
  });

  // Approximate create total for progress (unlinked checkboxes + YAML todos)
  let createTotal = 0;
  for (const note of notes) {
    const noteId = Number(note.Id);
    const links = await linkRowsForNote(noteId);
    const linkedMarkers = new Set(links.map((l) => l.MarkerId));
    const linkedText = new Set(links.map((l) => checkboxTextKey(noteId, l.Text)));
    for (const box of listNoteTaskCandidates(String(note.BodyMarkdown || ''))) {
      if (
        (box.markerId && linkedMarkers.has(box.markerId)) ||
        linkedText.has(checkboxTextKey(noteId, box.text))
      ) {
        continue;
      }
      createTotal += 1;
    }
  }

  await report({
    phase: 'create',
    done: 0,
    total: createTotal,
    created: 0,
    failed: 0,
    skipped: 0,
    label: createTotal
      ? `Creating ${createTotal} task${createTotal === 1 ? '' : 's'}…`
      : 'Nothing to create',
  });

  let createDone = 0;
  // Per-note project may differ (note linked to a parent in another Myelin project).
  // pushMissingCheckboxTasksForNote re-resolves and reloads the id set when needed.

  for (let ni = 0; ni < notes.length; ni++) {
    const note = notes[ni];
    const noteId = Number(note.Id);
    const noteResult = await pushMissingCheckboxTasksForNote({
      vaultId: params.vaultId,
      noteId,
      noteTitle: String(note.Title),
      notePath: String(note.Path),
      noteVisibility: note.Visibility ? String(note.Visibility) : null,
      bodyMarkdown: String(note.BodyMarkdown || ''),
      notePmTaskId: note.PmTaskId != null ? Number(note.PmTaskId) : null,
      notePmProjectId: note.PmProjectId != null ? Number(note.PmProjectId) : null,
      pmUserId: params.pmUserId,
      projectId: params.projectId,
      statusList,
      priorityId,
      projectTaskIds: null,
      subtaskPlanningAction: params.subtaskPlanningAction,
      // Only ask/apply removed-subtask policy for a single-note push (UI chooser).
      removedSubtaskAction:
        params.noteId != null ? params.removedSubtaskAction : undefined,
      onItem: async (label) => {
        createDone += 1;
        await report({
          phase: 'create',
          done: Math.min(createDone, createTotal || createDone),
          total: createTotal || createDone,
          created: result.created,
          failed: result.failed,
          skipped: result.skipped,
          label,
        });
      },
    });

    result.created += noteResult.created;
    result.updated += noteResult.updated;
    result.deleted += noteResult.deleted;
    result.detached += noteResult.detached;
    result.skipped += noteResult.skipped;
    result.failed += noteResult.failed;
    result.errors.push(...noteResult.errors);
    result.createdTaskIds.push(...noteResult.createdTaskIds);
    if (params.noteId != null) {
      result.bodyMarkdown = noteResult.bodyMarkdown;
    }

    await report({
      phase: 'create',
      done: Math.min(createDone, createTotal || createDone),
      total: createTotal || createDone,
      created: result.created,
      failed: result.failed,
      skipped: result.skipped,
      label: String(note.Title),
    });
  }

  return result;
}

/** Create one checkbox PM task (and missing ancestors for nesting). */
export async function pushSingleCheckboxTask(params: {
  vaultId: number;
  noteId: number;
  checkboxIndex: number;
  pmUserId: number;
  projectId: number;
  organizationId: number;
  /** Required when Myelin returns SUBTASK_PLANNING_CHOICE_REQUIRED for a nested create. */
  subtaskPlanningAction?: SubtaskPlanningAction;
}): Promise<{
  markerId: string;
  pmTaskId: number;
  pmProjectId: number;
  bodyMarkdown?: string;
  openUrl: string;
  alreadyLinked?: boolean;
}> {
  const [notes] = await pool.execute<RowDataPacket[]>(
    'SELECT * FROM Notes WHERE Id = ? AND VaultId = ? AND DeletedAt IS NULL',
    [params.noteId, params.vaultId]
  );
  if (!notes.length) {
    throw Object.assign(new Error('Note not found'), { status: 404 });
  }
  const note = notes[0];
  let body = String(note.BodyMarkdown || '');
  const originalBody = body;
  const noteTitle = String(note.Title);
  const notePmTaskId = note.PmTaskId != null ? Number(note.PmTaskId) : null;
  const projectId = await resolveNotePushProjectId({
    pmUserId: params.pmUserId,
    noteId: params.noteId,
    notePmTaskId,
    notePmProjectId: note.PmProjectId != null ? Number(note.PmProjectId) : null,
    vaultProjectId: params.projectId,
  });

  const ensuredFm = ensureFrontmatterTodoIds(body);
  if (ensuredFm.changed) body = ensuredFm.markdown;

  let candidates = listNoteTaskCandidates(body);
  const peek = candidates[params.checkboxIndex];
  if (!peek) {
    throw Object.assign(new Error('Checkbox not found'), { status: 404 });
  }

  if (peek.source === 'checkbox') {
    const ensured = ensureCheckboxMarker(body, params.checkboxIndex);
    if (!ensured) {
      throw Object.assign(new Error('Checkbox not found'), { status: 404 });
    }
    body = ensured.markdown;

    // Ensure markers for all checkboxes before/at target (needed for stable ancestor ids)
    let boxes = parseCheckboxes(body);
    const targetBox = boxes[params.checkboxIndex];
    if (!targetBox) {
      throw Object.assign(new Error('Checkbox not found'), { status: 404 });
    }
    for (let i = 0; i <= targetBox.index; i++) {
      boxes = parseCheckboxes(body);
      if (!boxes[i]?.markerId) {
        const e = ensureCheckboxMarker(body, i);
        if (e) body = e.markdown;
      }
    }
  }

  candidates = listNoteTaskCandidates(body);
  const target = candidates[params.checkboxIndex];
  if (!target?.markerId) {
    throw Object.assign(new Error('Task not found after marker'), { status: 404 });
  }

  // Ancestor chain: walk preceding tasks with a strict indent stack
  const stackBoxes: NoteTaskCandidate[] = [];
  for (const box of candidates) {
    if (box.index > target.index) break;
    while (stackBoxes.length && stackBoxes[stackBoxes.length - 1].indent >= box.indent) {
      stackBoxes.pop();
    }
    stackBoxes.push(box);
  }

  const { statusList, priorityId } = await loadStatusAndPriority(
    params.pmUserId,
    params.organizationId
  );
  const links = await linkRowsForNote(params.noteId);
  if (target.checked && !findExistingLink(params.noteId, target, links)) {
    throw Object.assign(new Error('Done checkboxes are not created as Myelin tasks'), {
      status: 400,
    });
  }
  const projectTaskIds = await loadProjectTaskIdSet(params.pmUserId, projectId);
  const synapseNoteUrl = buildSynapseNoteUrl(params.vaultId, params.noteId);
  let parentTaskId: number | null = notePmTaskId;
  let createdAny = false;
  let targetTaskId: number | null = null;

  for (const box of stackBoxes) {
    const markerId = box.markerId!;
    const existing = findExistingLink(params.noteId, box, links);
    if (existing) {
      const stale =
        projectTaskIds != null && !projectTaskIds.has(existing.PmTaskId);
      if (stale) {
        await clearCheckboxPmLink(params.noteId, existing.MarkerId);
        const idx = links.findIndex((l) => l.MarkerId === existing.MarkerId);
        if (idx >= 0) links.splice(idx, 1);
        logger.info('Stale checkbox PM link cleared before recreate', {
          noteId: params.noteId,
          markerId: existing.MarkerId,
          pmTaskId: existing.PmTaskId,
        });
      } else {
        // Heal marker mismatch so the UI can resolve the openUrl on reload
        if (existing.MarkerId !== markerId || existing.Text !== box.text) {
          await persistCheckboxLink({
            noteId: params.noteId,
            markerId,
            text: box.text,
            checked: box.checked,
            taskId: existing.PmTaskId,
            projectId,
          });
          if (existing.MarkerId !== markerId) {
            await clearCheckboxPmLink(params.noteId, existing.MarkerId);
            const idx = links.findIndex((l) => l.MarkerId === existing.MarkerId);
            if (idx >= 0) links.splice(idx, 1);
          }
          links.push({
            MarkerId: markerId,
            Text: box.text,
            PmTaskId: existing.PmTaskId,
          });
        }
        parentTaskId = existing.PmTaskId;
        if (box.index === target.index) targetTaskId = existing.PmTaskId;
        continue;
      }
    }

    const statusId = statusIdForCandidate(statusList, box);
    if (!statusId) {
      throw Object.assign(new Error('Could not resolve PM task status'), { status: 400 });
    }

    const sprintId = await vaultDefaultSprintId(params.vaultId);
    const estimateFields = estimateCreateFields(box);
    let taskId: number | null = null;

    if (parentTaskId && params.subtaskPlanningAction) {
      if (
        params.subtaskPlanningAction === 'distribute' &&
        (estimateFields.estimatedHours == null || !Number.isFinite(estimateFields.estimatedHours))
      ) {
        throw Object.assign(
          new Error(
            'Distribute requires estimate hours on each checkbox. Set hours on the note tasks, then retry.'
          ),
          { status: 400, code: 'SUBTASK_HOURS_MISMATCH' }
        );
      }
      const batch = await createPmSubtasksBatch(params.pmUserId, parentTaskId, {
        subtaskPlanningAction: params.subtaskPlanningAction,
        subtasks: [
          {
            taskName: taskNameForPm(box, noteTitle),
            description:
              box.source === 'frontmatter'
                ? `<p>From Synapse note <strong>${noteTitle}</strong> (YAML todo)</p>`
                : `<p>From Synapse note <strong>${noteTitle}</strong></p>`,
            status: statusId,
            priority: priorityId,
            estimatedHours: estimateFields.estimatedHours ?? null,
            synapseVaultId: params.vaultId,
            synapseNoteId: params.noteId,
            synapseMarkerId: markerId,
            synapseNoteUrl,
          },
        ],
        sprintId,
      });
      if (!batch.ok) {
        throw Object.assign(new Error(batch.data.message || 'Failed to create PM subtask'), {
          status: batch.status,
          code: (batch.data as { code?: string }).code,
          data: (batch.data as { data?: unknown }).data,
        });
      }
      taskId = Number(batch.data.data?.children?.[0]?.Id) || null;
    } else {
      const created = await createPmTask(params.pmUserId, {
        projectId,
        taskName: taskNameForPm(box, noteTitle),
        description:
          box.source === 'frontmatter'
            ? `<p>From Synapse note <strong>${noteTitle}</strong> (YAML todo)</p>`
            : `<p>From Synapse note <strong>${noteTitle}</strong></p>`,
        status: statusId,
        priority: priorityId,
        parentTaskId: parentTaskId || undefined,
        ...estimateFields,
        synapseVaultId: params.vaultId,
        synapseNoteId: params.noteId,
        synapseMarkerId: markerId,
        synapseNoteUrl,
        sprintId,
      });
      if (!created.ok) {
        throw Object.assign(new Error(created.data.message || 'Failed to create PM task'), {
          status: created.status,
          code: (created.data as { code?: string }).code,
          data: (created.data as { data?: unknown }).data,
        });
      }
      taskId = pickTaskId(created.data);
    }

    if (!taskId) {
      throw Object.assign(new Error('PM did not return task id'), { status: 500 });
    }
    await persistCheckboxLink({
      noteId: params.noteId,
      markerId,
      text: box.text,
      checked: box.checked,
      taskId,
      projectId,
    });
    links.push({ MarkerId: markerId, Text: box.text, PmTaskId: taskId });
    parentTaskId = taskId;
    createdAny = true;
    if (box.index === target.index) targetTaskId = taskId;
  }

  if (!targetTaskId) {
    throw Object.assign(new Error('Failed to create PM task'), { status: 500 });
  }

  if (body !== originalBody) {
    await pool.execute('UPDATE Notes SET BodyMarkdown = ? WHERE Id = ?', [body, params.noteId]);
    await snapshotRevision(params.noteId, params.pmUserId, {
      title: noteTitle,
      path: String(note.Path),
      bodyMarkdown: body,
      frontmatterJson: null,
      visibility: note.Visibility ? String(note.Visibility) : null,
    });
  }

  return {
    markerId: target.markerId,
    pmTaskId: targetTaskId,
    pmProjectId: projectId,
    /** Always return current body so the editor can pick up markers. */
    bodyMarkdown: body,
    openUrl: buildPmTaskOpenUrl(projectId, targetTaskId),
    alreadyLinked: !createdAny,
  };
}

export { buildPmTaskOpenUrl };
