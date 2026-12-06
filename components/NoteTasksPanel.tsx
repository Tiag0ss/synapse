'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listNoteTaskCandidates, sumNoteTaskEstimateHours } from '@/lib/noteTasks';
import {
  computeFrontmatterCategoryEstimates,
  recalculateFrontmatterEstimations,
} from '@/lib/frontmatter';
import {
  resolveCrossVaultWikilink,
  resolveNoteId,
  type LinkableVaultNotes,
  type NoteResolveEntry,
} from '@/lib/notePaths';
import { renderInlineMarkdown } from '@/lib/renderMarkdown';
import AiTodosReviewModal, {
  type ExistingTodoSuggestion,
  type ProposedTodoSuggestion,
} from '@/components/AiTodosReviewModal';
import ConfirmModal from '@/components/ConfirmModal';
import LinkOrCreatePmTaskModal from '@/components/LinkOrCreatePmTaskModal';
import { useI18n } from '@/lib/i18n/provider';

interface NoteTaskItem {
  index: number;
  text: string;
  checked: boolean;
  partial: boolean;
  cancelled: boolean;
  markerId: string | null;
  indent: number;
  source: 'checkbox' | 'frontmatter';
  linkedNote: string | null;
  category: string | null;
  estimateHours: number | null;
  pmTaskId: number | null;
  openUrl: string | null;
}

interface NoteTasksPanelProps {
  vaultId: string;
  noteId: number;
  noteTitle?: string;
  body: string;
  hasProject: boolean;
  /**
   * Apply body already persisted by the server (PM sync / markers).
   * Must not leave the editor dirty or skip a needed save.
   * Pass updatedAt when the API returns it (optimistic concurrency).
   */
  onBodyChange: (body: string, meta?: { updatedAt?: string | null }) => void;
  /**
   * Client-side body rewrite that must be saved (e.g. Recalculate estimates).
   * Receives the full markdown and should persist it to the DB.
   */
  onCommitBody?: (body: string) => Promise<boolean>;
  /** Persist dirty editor content before PM ops that read the note from DB. */
  onEnsureSaved?: () => Promise<boolean>;
  onStatus?: (msg: string) => void;
  compact?: boolean;
  readOnly?: boolean;
  notes?: NoteResolveEntry[];
  linkableVaults?: LinkableVaultNotes[];
  onOpenNote?: (noteId: number) => void;
  onOpenCrossVaultNote?: (vaultId: number, noteId: number) => void;
  /** Peek a note from an inline mention/wikilink in the task label. */
  onPeekNote?: (target: { noteId: number; vaultId: number; titleHint?: string }) => void;
  /** Open Vault Planner / PM integration settings (link/create/unlink lives there). */
  onOpenPmSettings?: () => void;
  /** Hub overview: no create/link/unlink; status toggle still allowed (pushes to Myelin). */
  pullOnly?: boolean;
  /** Pull Myelin tasks into the hub overview (My work vault only). */
  onRefreshPlanner?: () => void | Promise<void>;
  refreshingPlanner?: boolean;
  /** Share Planner links with the editor so it does not re-fetch /checkboxes. */
  onPlannerLinksChange?: (
    links: Array<{
      markerId: string | null;
      openUrl: string | null;
      pmTaskId: number | null;
      statusName?: string | null;
      statusTone?: 'todo' | 'progress' | 'done' | 'cancelled' | null;
    }>
  ) => void;
}

export default function NoteTasksPanel({
  vaultId,
  noteId,
  noteTitle,
  body,
  hasProject,
  onBodyChange,
  onCommitBody,
  onEnsureSaved,
  onStatus,
  compact = false,
  readOnly = false,
  notes = [],
  linkableVaults = [],
  onOpenNote,
  onOpenCrossVaultNote,
  onPeekNote,
  onOpenPmSettings,
  onPlannerLinksChange,
  pullOnly = false,
  onRefreshPlanner,
  refreshingPlanner = false,
}: NoteTasksPanelProps) {
  const { t } = useI18n();
  const [items, setItems] = useState<NoteTaskItem[]>([]);
  const [notePmTaskId, setNotePmTaskId] = useState<number | null>(null);
  const [noteOpenUrl, setNoteOpenUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiExisting, setAiExisting] = useState<ExistingTodoSuggestion[]>([]);
  const [aiProposed, setAiProposed] = useState<ProposedTodoSuggestion[]>([]);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [chooserItem, setChooserItem] = useState<NoteTaskItem | null>(null);
  const [noteChooserOpen, setNoteChooserOpen] = useState(false);
  const [planningChoiceItem, setPlanningChoiceItem] = useState<NoteTaskItem | null>(null);
  /** Bulk Note + Subtasks waiting on keep/distribute/rollup for a planned parent. */
  const [planningBulkPending, setPlanningBulkPending] = useState(false);
  const [planningParentHours, setPlanningParentHours] = useState<number | null>(null);
  const [planningHasAllocations, setPlanningHasAllocations] = useState(false);
  const [removedSubtasksPending, setRemovedSubtasksPending] = useState<
    Array<{ taskId: number; taskName: string }> | null
  >(null);
  const [pendingRemovedAction, setPendingRemovedAction] = useState<
    'delete' | 'detach' | undefined
  >(undefined);
  const bodyRef = useRef(body);
  bodyRef.current = body;

  const applyBodyFromServer = useCallback(
    (next: unknown, updatedAt?: string | null) => {
      if (typeof next !== 'string') return;
      if (next !== bodyRef.current) {
        onBodyChange(next, updatedAt != null ? { updatedAt } : undefined);
        return;
      }
      if (updatedAt) onBodyChange(next, { updatedAt });
    },
    [onBodyChange]
  );

  const load = useCallback(async () => {
    const res = await fetch(`/api/vaults/${vaultId}/notes/${noteId}/checkboxes`, {
      credentials: 'include',
    });
    const data = await res.json();
    if (res.ok) {
      setNeedsReauth(false);
      const payload = data.data;
      const list = Array.isArray(payload) ? payload : payload?.items || [];
      setItems(
        list.map(
          (b: {
            index: number;
            text: string;
            checked: boolean;
            partial?: boolean;
            cancelled?: boolean;
            markerId: string | null;
            indent?: number;
            source?: 'checkbox' | 'frontmatter';
            linkedNote?: string | null;
            category?: string | null;
            estimateHours?: number | null;
            pmTaskId: number | null;
            openUrl: string | null;
          }) => ({
            index: b.index,
            text: b.text,
            checked: b.checked,
            partial: Boolean(b.partial),
            cancelled: Boolean(b.cancelled),
            markerId: b.markerId,
            indent: typeof b.indent === 'number' ? b.indent : 0,
            source:
              b.source === 'frontmatter' ||
              (typeof b.markerId === 'string' && b.markerId.startsWith('fm:'))
                ? 'frontmatter'
                : 'checkbox',
            linkedNote: b.linkedNote ? String(b.linkedNote) : null,
            category: b.category ? String(b.category) : null,
            estimateHours:
              b.estimateHours != null && Number.isFinite(Number(b.estimateHours))
                ? Number(b.estimateHours)
                : null,
            pmTaskId: b.pmTaskId,
            openUrl: b.openUrl,
          })
        )
      );
      onPlannerLinksChange?.(
        list.map(
          (b: {
            markerId: string | null;
            openUrl: string | null;
            pmTaskId: number | null;
            statusName?: string | null;
            statusTone?: 'todo' | 'progress' | 'done' | 'cancelled' | null;
          }) => ({
            markerId: b.markerId,
            openUrl: b.openUrl,
            pmTaskId: b.pmTaskId,
            statusName: b.statusName ?? null,
            statusTone: b.statusTone ?? null,
          })
        )
      );
      setNotePmTaskId(
        payload && !Array.isArray(payload) && payload.notePmTaskId != null
          ? Number(payload.notePmTaskId)
          : null
      );
      setNoteOpenUrl(
        payload && !Array.isArray(payload) && payload.noteOpenUrl
          ? String(payload.noteOpenUrl)
          : null
      );
      if (payload && !Array.isArray(payload) && typeof payload.bodyMarkdown === 'string') {
        applyBodyFromServer(
          payload.bodyMarkdown,
          typeof payload.updatedAt === 'string' ? payload.updatedAt : null
        );
        if (payload.syncedFromPm > 0) {
          onStatus?.(
            payload.syncedFromPm === 1
              ? t('status.syncedOneTaskFromMyelin')
              : t('status.syncedTasksFromMyelin', { count: payload.syncedFromPm })
          );
        } else if (payload.clearedStale > 0) {
          onStatus?.(
            payload.clearedStale === 1
              ? t('status.clearedOneStaleMyelinLink')
              : t('status.clearedStaleMyelinLinks', { count: payload.clearedStale })
          );
        }
      }
      return;
    }
    setItems(
      listNoteTaskCandidates(body).map((b) => ({
        index: b.index,
        text: b.text,
        checked: b.checked,
        partial: Boolean(b.partial),
        cancelled: Boolean(b.cancelled),
        markerId: b.markerId,
        indent: b.indent,
        source: b.source,
        linkedNote: b.linkedNote ? String(b.linkedNote) : null,
        category: b.category ? String(b.category) : null,
        estimateHours:
          b.estimate?.estimatedHours != null ? Number(b.estimate.estimatedHours) : null,
        pmTaskId: null,
        openUrl: null,
      }))
    );
    onPlannerLinksChange?.([]);
     
  }, [vaultId, noteId, applyBodyFromServer, onStatus, onPlannerLinksChange]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (readOnly) {
      setAiEnabled(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' });
        const json = await res.json();
        if (cancelled || !res.ok) return;
        setAiEnabled(Boolean(json.data?.ai?.enabled));
      } catch {
        if (!cancelled) setAiEnabled(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [readOnly]);

  useEffect(() => {
    const local = listNoteTaskCandidates(body);
    setItems((prev) =>
      local.map((b) => {
        const old =
          (b.markerId && prev.find((p) => p.markerId === b.markerId)) ||
          prev.find((p) => p.index === b.index && p.text === b.text);
        return {
          index: b.index,
          text: b.text,
          checked: b.checked,
          partial: Boolean(b.partial),
          cancelled: Boolean(b.cancelled),
          markerId: b.markerId || old?.markerId || null,
          indent: b.indent,
          source: b.source,
          linkedNote: b.linkedNote ? String(b.linkedNote) : old?.linkedNote ?? null,
          category: b.category ? String(b.category) : null,
          estimateHours:
            b.estimate?.estimatedHours != null ? Number(b.estimate.estimatedHours) : null,
          pmTaskId: old?.pmTaskId ?? null,
          openUrl: old?.openUrl ?? null,
        };
      })
    );
  }, [body]);

  const ensureSaved = async () => {
    if (!onEnsureSaved) return true;
    return onEnsureSaved();
  };

  const toggleLocked = readOnly;

  const toggle = async (item: NoteTaskItem) => {
    if (readOnly) return;
    if (!(await ensureSaved())) {
      onStatus?.(t('status.saveBeforeUpdatingTasks'));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${noteId}/checkboxes`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          index: item.index,
          markerId: item.markerId || undefined,
          checked: !item.checked,
        }),
      });
      const data = await res.json();
      if (res.ok && data.data?.bodyMarkdown != null) {
        applyBodyFromServer(data.data.bodyMarkdown, data.data.updatedAt);
        onStatus?.(item.checked ? t('status.markedOpen') : t('status.markedDone'));
        await load();
      } else {
        if (data.reauth) setNeedsReauth(true);
        onStatus?.(data.message || t('status.couldNotUpdateCheckbox'));
      }
    } finally {
      setBusy(false);
    }
  };

  const createTask = async (
    item: NoteTaskItem,
    subtaskPlanningAction?: 'keep' | 'distribute' | 'rollup'
  ) => {
    if (!hasProject) {
      onStatus?.(t('status.linkMyelinInVaultSettings'));
      return;
    }
    if (!(await ensureSaved())) {
      onStatus?.(t('status.saveBeforeCreatingTasks'));
      return;
    }
    if (subtaskPlanningAction === 'distribute') {
      const hours = item.estimateHours;
      if (hours == null || !Number.isFinite(hours)) {
        onStatus?.(
          'Distribute requires hours on this checkbox. Set estimate hours on the note task, then retry.'
        );
        return;
      }
      if (planningParentHours != null && Math.abs(hours - planningParentHours) > 0.01) {
        onStatus?.(
          `Distribute requires checkbox hours to match the parent total (${planningParentHours}h). This checkbox has ${hours}h.`
        );
        return;
      }
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${noteId}/checkboxes/push`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          index: item.index,
          ...(subtaskPlanningAction ? { subtaskPlanningAction } : {}),
        }),
      });
      const data = await res.json();
      if (res.ok || (res.status === 409 && data.data?.pmTaskId && data.code !== 'SUBTASK_PLANNING_CHOICE_REQUIRED')) {
        applyBodyFromServer(data.data?.bodyMarkdown);
        onStatus?.(
          res.ok && !data.data?.alreadyLinked
            ? t('status.createdMyelinTask', { id: data.data.pmTaskId })
            : t('status.alreadyLinkedAsMyelin', { id: data.data.pmTaskId })
        );
        setChooserItem(null);
        setPlanningChoiceItem(null);
        setPlanningParentHours(null);
        setPlanningHasAllocations(false);
        await load();
      } else if (res.status === 409 && data.code === 'SUBTASK_PLANNING_CHOICE_REQUIRED') {
        setPlanningChoiceItem(item);
        setPlanningParentHours(
          data.data?.estimatedHours != null ? Number(data.data.estimatedHours) : null
        );
        setPlanningHasAllocations(Boolean(data.data?.hasAllocations));
        onStatus?.(
          data.message ||
            'This parent task is planned or budgeted. Choose how to add subtasks.'
        );
      } else {
        if (data.reauth) setNeedsReauth(true);
        onStatus?.(data.message || t('status.couldNotCreateTask'));
      }
    } finally {
      setBusy(false);
    }
  };

  const createNoteTask = async (
    withCheckboxes: boolean,
    subtaskPlanningAction?: 'keep' | 'distribute' | 'rollup',
    removedSubtaskAction?: 'delete' | 'detach'
  ) => {
    if (!hasProject) {
      onStatus?.(t('status.linkMyelinInVaultSettings'));
      return;
    }
    if (!(await ensureSaved())) {
      onStatus?.(t('status.saveBeforeCreatingTasks'));
      return;
    }
    if (withCheckboxes && subtaskPlanningAction === 'distribute') {
      const missingHours = items.filter(
        (i) => !i.pmTaskId && !i.checked && (i.estimateHours == null || !Number.isFinite(i.estimateHours))
      );
      if (missingHours.length > 0) {
        onStatus?.(
          'Distribute requires hours on every unlinked checkbox. Set estimate hours, then retry.'
        );
        return;
      }
    }
    const resolvedRemovedAction = removedSubtaskAction ?? pendingRemovedAction;
    setBusy(true);
    try {
      // Note already linked → only push missing checkboxes (same planning-aware path).
      const usePushMissing = withCheckboxes && notePmTaskId != null;
      const res = await fetch(
        usePushMissing
          ? `/api/vaults/${vaultId}/notes/${noteId}/checkboxes/push-missing`
          : `/api/vaults/${vaultId}/notes/${noteId}/push-task`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            usePushMissing
              ? {
                  ...(subtaskPlanningAction ? { subtaskPlanningAction } : {}),
                  ...(resolvedRemovedAction
                    ? { removedSubtaskAction: resolvedRemovedAction }
                    : {}),
                }
              : {
                  withCheckboxes,
                  ...(subtaskPlanningAction ? { subtaskPlanningAction } : {}),
                }
          ),
        }
      );
      const data = await res.json();
      if (res.ok) {
        applyBodyFromServer(data.data?.bodyMarkdown);
        if (usePushMissing) {
          onStatus?.(
            t('status.bulkCreateSummary', {
              created: data.data?.created ?? 0,
              updated: data.data?.updated ?? 0,
              deleted: data.data?.deleted ?? 0,
              detached: data.data?.detached ?? 0,
              skipped: data.data?.skipped ?? 0,
              failed: data.data?.failed ?? 0,
            }) +
              (data.data?.errors?.length
                ? t('status.bulkCreateErrorsSuffix', { count: data.data.errors.length })
                : '')
          );
        } else {
          const created = data.data?.checkboxes?.created;
          const base = data.data?.alreadyLinked
            ? t('status.noteAlreadyLinkedAsMyelin', { id: data.data.pmTaskId })
            : t('status.createdNoteTask', { id: data.data.pmTaskId });
          const suffix =
            created != null
              ? t('status.noteTaskCheckboxesSuffix', { count: created })
              : '';
          onStatus?.(`${base}${suffix}`);
        }
        setNoteChooserOpen(false);
        setPlanningBulkPending(false);
        setPlanningChoiceItem(null);
        setPlanningParentHours(null);
        setPlanningHasAllocations(false);
        setRemovedSubtasksPending(null);
        setPendingRemovedAction(undefined);
        await load();
      } else if (res.status === 409 && data.code === 'REMOVED_SUBTASKS_CHOICE_REQUIRED') {
        const removed = Array.isArray(data.data?.removed)
          ? (data.data.removed as Array<{ taskId?: number; taskName?: string }>)
              .map((r) => ({
                taskId: Number(r.taskId),
                taskName: String(r.taskName || `#${r.taskId}`),
              }))
              .filter((r) => Number.isFinite(r.taskId) && r.taskId > 0)
          : [];
        setRemovedSubtasksPending(removed);
        onStatus?.(data.message || t('chrome.removedSubtasksTitle'));
      } else if (res.status === 409 && data.code === 'SUBTASK_PLANNING_CHOICE_REQUIRED') {
        setPlanningBulkPending(true);
        setPlanningChoiceItem(null);
        setPlanningParentHours(
          data.data?.estimatedHours != null ? Number(data.data.estimatedHours) : null
        );
        setPlanningHasAllocations(Boolean(data.data?.hasAllocations));
        onStatus?.(
          data.message ||
            'This parent task is planned or budgeted. Choose how to add subtasks.'
        );
      } else {
        if (data.reauth) setNeedsReauth(true);
        onStatus?.(data.message || t('status.couldNotCreateNoteTask'));
      }
    } finally {
      setBusy(false);
    }
  };

  const linkNoteTask = async (pmTaskId: number, pmProjectId: number) => {
    if (!hasProject) {
      onStatus?.(t('status.linkMyelinInVaultSettings'));
      return;
    }
    if (!(await ensureSaved())) {
      onStatus?.(t('status.saveBeforeLinkingTasks'));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${noteId}/link-pm`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pmTaskId, pmProjectId }),
      });
      const data = await res.json();
      if (res.ok || (res.status === 409 && data.data?.pmTaskId)) {
        onStatus?.(
          res.ok
            ? t('status.linkedToMyelin', { id: data.data?.pmTaskId ?? pmTaskId })
            : t('status.noteAlreadyLinkedAsMyelin', { id: data.data?.pmTaskId ?? pmTaskId })
        );
        setNoteChooserOpen(false);
        await load();
      } else {
        if (data.reauth) setNeedsReauth(true);
        onStatus?.(data.message || t('status.couldNotLinkTask'));
      }
    } finally {
      setBusy(false);
    }
  };

  const linkTask = async (item: NoteTaskItem, pmTaskId: number, pmProjectId: number) => {
    if (!hasProject) {
      onStatus?.(t('status.linkMyelinInVaultSettings'));
      return;
    }
    if (!(await ensureSaved())) {
      onStatus?.(t('status.saveBeforeLinkingTasks'));
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${noteId}/checkboxes/link`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ index: item.index, pmTaskId, pmProjectId }),
      });
      const data = await res.json();
      if (res.ok) {
        applyBodyFromServer(data.data?.bodyMarkdown);
        onStatus?.(t('status.linkedToMyelin', { id: data.data?.pmTaskId ?? pmTaskId }));
        setChooserItem(null);
        await load();
      } else {
        if (data.reauth) setNeedsReauth(true);
        onStatus?.(data.message || t('status.couldNotLinkTask'));
      }
    } finally {
      setBusy(false);
    }
  };

  // Done checkboxes are not offered for Myelin create (open + unlinked only).
  const missingCount = items.filter((i) => !i.pmTaskId && !i.checked).length;
  const totalHours = useMemo(() => sumNoteTaskEstimateHours(body), [body]);
  const categoryEstimates = useMemo(
    () => computeFrontmatterCategoryEstimates(body),
    [body]
  );
  const hasEstimateSources = useMemo(
    () =>
      listNoteTaskCandidates(body).some(
        (t) => t.estimate?.estimatedHours != null && Number.isFinite(t.estimate.estimatedHours)
      ),
    [body]
  );

  const recalculateEstimates = async () => {
    if (readOnly) return;
    const result = recalculateFrontmatterEstimations(body);
    if (!result.changed) {
      onStatus?.(
        result.totalHours > 0
          ? t('status.estimatesAlreadyUpToDate', { hours: result.totalHours })
          : t('status.noTaskHoursToRecalculate')
      );
      return;
    }
    setBusy(true);
    try {
      // Must persist: export/PM read BodyMarkdown from DB, not the editor buffer.
      if (onCommitBody) {
        const ok = await onCommitBody(result.markdown);
        if (!ok) {
          onStatus?.(t('status.estimatesUpdatedSaveFailed'));
          return;
        }
      } else {
        onBodyChange(result.markdown);
      }
      const catCount = Object.keys(result.categories).length;
      onStatus?.(
        t('status.updatedEstimate', { catCount, hours: result.totalHours })
      );
    } finally {
      setBusy(false);
    }
  };

  const suggestTodosWithAi = async () => {
    if (readOnly || !aiEnabled) return;
    setAiModalOpen(true);
    setAiBusy(true);
    setAiError('');
    setAiExisting([]);
    setAiProposed([]);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${noteId}/ai/suggest-todos`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bodyMarkdown: bodyRef.current }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAiError(data.message || t('status.failedSuggestTodos'));
        onStatus?.(data.message || t('status.aiTodoSuggestionsFailed'));
        return;
      }
      setAiExisting((data.data?.existing || []) as ExistingTodoSuggestion[]);
      setAiProposed((data.data?.proposed || []) as ProposedTodoSuggestion[]);
    } catch {
      setAiError(t('status.networkErrorOllama'));
      onStatus?.(t('status.aiTodoSuggestionsFailed'));
    } finally {
      setAiBusy(false);
    }
  };

  const applyAiTodos = async (nextMarkdown: string) => {
    if (onCommitBody) {
      const ok = await onCommitBody(nextMarkdown);
      if (!ok) {
        onStatus?.(t('status.todosUpdatedSaveFailed'));
        throw new Error('save failed');
      }
    } else {
      onBodyChange(nextMarkdown);
    }
    setAiModalOpen(false);
    onStatus?.(t('status.frontmatterTodosUpdatedAi'));
    await load();
  };

  const showPanel = items.length > 0 || !readOnly || pullOnly;

  const refreshPlanner = async () => {
    if (!onRefreshPlanner) return;
    setBusy(true);
    try {
      await onRefreshPlanner();
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!showPanel) return null;

  return (
    <>
    <div className={compact ? '' : 'rounded-xl border border-[var(--border)] bg-[var(--panel)]/50 p-3'}>
      {needsReauth && (
        <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-100">
          <p>{t('chrome.reconnectMyelinTasks')}</p>
          <div className="mt-1.5 flex flex-wrap gap-3">
            <a
              href="/api/auth/sso/start"
              className="font-medium text-[var(--accent-soft)] no-underline hover:underline"
            >
              {t('chrome.reconnectSso')}
            </a>
            <a href="/profile" className="font-medium text-[var(--accent-soft)] no-underline hover:underline">
              {t('chrome.addPersonalTokenProfile')}
            </a>
          </div>
        </div>
      )}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
          {pullOnly ? t('chrome.myelinTasks') : `${t('chrome.tasksPanel')} · ${items.length}`}
          {totalHours > 0 ? (
            <>
              {' · '}
              <span className="group/hours relative inline-block">
                <span
                  className="cursor-default border-b border-dotted border-[var(--muted)]/50 text-[var(--text)]"
                  tabIndex={0}
                  aria-describedby="note-tasks-hours-breakdown"
                >
                  {totalHours}h
                </span>
                <span
                  id="note-tasks-hours-breakdown"
                  role="tooltip"
                  className="pointer-events-none absolute left-0 top-full z-20 mt-1.5 hidden min-w-[9rem] rounded-lg border border-[var(--border)] bg-[var(--panel)] px-2.5 py-2 text-left font-normal normal-case tracking-normal shadow-lg group-hover/hours:block group-focus-within/hours:block"
                >
                  <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                    {t('chrome.byCategory')}
                  </span>
                  <span className="block space-y-0.5 text-[11px] text-[var(--text)]">
                    {Object.entries(categoryEstimates.categories).map(([name, hours]) => (
                      <span key={name} className="flex justify-between gap-4">
                        <span className="text-[var(--muted)]">{name}</span>
                        <span className="tabular-nums">{hours}h</span>
                      </span>
                    ))}
                    <span className="mt-1 flex justify-between gap-4 border-t border-[var(--border)] pt-1 font-medium">
                      <span>{t('chrome.totalLabel')}</span>
                      <span className="tabular-nums">{categoryEstimates.totalHours}h</span>
                    </span>
                  </span>
                </span>
              </span>
            </>
          ) : null}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {pullOnly && onRefreshPlanner ? (
            <button
              type="button"
              className="btn-primary py-1 text-[11px]"
              disabled={busy || refreshingPlanner}
              title={t('chrome.refreshTasks')}
              onClick={() => void refreshPlanner()}
            >
              {refreshingPlanner || busy ? t('chrome.refreshing') : t('chrome.refreshTasks')}
            </button>
          ) : (
            <span className="text-[10px] text-[var(--muted)]">
              {t('chrome.doneCount', { count: items.filter((i) => i.checked).length })}
              {missingCount > 0 ? t('chrome.unlinkedSuffix', { count: missingCount }) : ''}
            </span>
          )}
        </div>
      </div>

      {pullOnly && (
        <p className="mb-3 text-[11px] text-[var(--muted)]">{t('chrome.pullOnlyTasksHint')}</p>
      )}

      {!readOnly && !pullOnly && (hasEstimateSources || aiEnabled) && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {hasEstimateSources && (
            <button
              type="button"
              className="btn-ghost py-1 text-[11px]"
              disabled={busy || aiBusy}
              title={t('chrome.sumEstimatesTitle')}
              onClick={() => void recalculateEstimates()}
            >
              {t('chrome.recalculateEstimates')}
            </button>
          )}
          {aiEnabled && (
            <button
              type="button"
              className="btn-ghost py-1 text-[11px]"
              disabled={busy || aiBusy}
              title={t('chrome.askOllamaTodosTitle')}
              onClick={() => void suggestTodosWithAi()}
            >
              {t('chrome.suggestTodosAi')}
            </button>
          )}
        </div>
      )}

      {!pullOnly && (
      <div className="mb-3 space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)]/40 px-2.5 py-2">
        <p className="text-[11px] text-[var(--muted)]">
          {noteTitle
            ? t('chrome.noteTaskWithTitle', { title: noteTitle })
            : t('chrome.noteTaskLabel')}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {notePmTaskId ? (
            <>
              <a
                href={noteOpenUrl || '#'}
                target="_blank"
                rel="noreferrer"
                className="btn-ghost py-1 text-[11px] no-underline"
                title={t('chrome.openNoteTaskMyelin')}
              >
                Myelin #{notePmTaskId}
              </a>
              {!readOnly && (
                <button
                  type="button"
                  className="btn-primary py-1 text-[11px]"
                  disabled={busy || !hasProject}
                  title={
                    hasProject
                      ? items.some((i) => i.pmTaskId) || missingCount === 0
                        ? t('chrome.updateNoteSubtasksTitle')
                        : t('chrome.createNoteSubtasksTitle')
                      : t('chrome.createNoteTaskNoProject')
                  }
                  onClick={() => {
                    // Linked children (or hours-only sync) → keep; first create may need planning chooser.
                    if (items.some((i) => i.pmTaskId) || missingCount === 0) {
                      void createNoteTask(true, 'keep');
                    } else {
                      void createNoteTask(true);
                    }
                  }}
                >
                  {items.some((i) => i.pmTaskId) || missingCount === 0
                    ? missingCount > 0
                      ? t('chrome.updateNoteSubtasksCount', { count: missingCount })
                      : t('chrome.updateNoteSubtasks')
                    : t('chrome.createNoteSubtasksCount', { count: missingCount })}
                </button>
              )}
            </>
          ) : !readOnly ? (
            <>
              <button
                type="button"
                className="btn-primary py-1 text-[11px]"
                disabled={busy || !hasProject}
                title={
                  hasProject
                    ? t('chrome.linkOrCreateNoteTaskTitle')
                    : t('chrome.createNoteTaskNoProject')
                }
                onClick={() => setNoteChooserOpen(true)}
              >
                {t('chrome.linkCreate')}
              </button>
              {items.length > 0 && (
                <button
                  type="button"
                  className="btn-ghost py-1 text-[11px]"
                  disabled={busy || !hasProject}
                  title={
                    hasProject
                      ? t('chrome.notePlusSubtasksTitle')
                      : t('chrome.createNoteTaskNoProject')
                  }
                  onClick={() => void createNoteTask(true)}
                >
                  {t('chrome.notePlusSubtasks')}
                </button>
              )}
            </>
          ) : (
            <span className="text-[11px] text-[var(--muted)]">{t('chrome.noNoteLevelTask')}</span>
          )}
        </div>
        {!readOnly && !pullOnly && hasProject && missingCount > 0 && (
          <p className="text-[11px] text-[var(--muted)]">
            {t('chrome.unlinkedUse', { count: missingCount })}{' '}
            <span className="text-[var(--text)]">{t('chrome.linkCreate')}</span>{' '}
            {t('chrome.onTaskOrOpen')}{' '}
            {onOpenPmSettings ? (
              <button
                type="button"
                className="font-medium text-[var(--accent-soft)] underline-offset-2 hover:underline"
                onClick={() => onOpenPmSettings()}
              >
                {t('chrome.vaultMyelinSettings')}
              </button>
            ) : (
              <span className="text-[var(--text)]">{t('chrome.vaultMyelinSettings')}</span>
            )}{' '}
            {t('chrome.forBulkActions')}
          </p>
        )}
      </div>
      )}

      {items.length === 0 ? (
        <p className="text-[11px] text-[var(--muted)]">
          {pullOnly ? t('chrome.emptyPullOnlyTasks') : t('chrome.emptyTasksHint')}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li
              key={`${item.index}-${item.markerId || item.text}`}
              className="flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-[var(--surface-2)]/60"
              style={{ paddingLeft: `${0.25 + Math.min(item.indent, 12) * 0.35}rem` }}
            >
              <button
                type="button"
                disabled={busy || toggleLocked}
                onClick={() => void toggle(item)}
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border text-xs transition ${
                  item.checked
                    ? 'border-emerald-400/60 bg-emerald-500/25 text-emerald-200'
                    : item.partial
                      ? 'border-amber-400/60 bg-amber-500/25 text-amber-100'
                      : 'border-[var(--border-strong)] text-transparent hover:border-[var(--accent)]'
                }`}
                title={
                  toggleLocked
                    ? item.checked
                      ? t('chrome.taskDone')
                      : item.partial
                        ? t('chrome.taskInProgress')
                        : t('chrome.taskOpen')
                    : item.checked
                      ? t('chrome.markAsOpen')
                      : t('chrome.markAsDone')
                }
                aria-label={item.checked ? t('chrome.markAsOpen') : t('chrome.markAsDone')}
              >
                {item.partial && !item.checked ? '−' : '✓'}
              </button>
              {item.source === 'frontmatter' && (
                <span
                  className="shrink-0 rounded border border-[var(--border)] px-1 py-0.5 text-[9px] font-medium uppercase tracking-wide text-[var(--muted)]"
                  title={t('chrome.fromYamlTodos')}
                >
                  YAML
                </span>
              )}
              {item.category ? (
                <span
                  className="shrink-0 rounded border border-[var(--border)] px-1 py-0.5 text-[9px] font-medium text-[var(--accent-soft)]"
                  title={t('chrome.categoryLabel')}
                >
                  {item.category}
                </span>
              ) : null}
              {item.estimateHours != null ? (
                <span className="shrink-0 text-[10px] text-[var(--muted)]" title={t('chrome.estimateLabel')}>
                  {item.estimateHours}h
                </span>
              ) : null}
              <span
                className={`synapse-task-label min-w-0 flex-1 cursor-default text-sm leading-snug ${
                  item.cancelled
                    ? 'text-[var(--muted)] line-through'
                    : item.checked
                      ? 'text-[var(--muted)]'
                      : 'text-[var(--text)]'
                }`}
                onClick={(e) => {
                  const locked = (e.target as HTMLElement).closest(
                    '.synapse-wikilink.is-locked'
                  );
                  if (locked) {
                    e.preventDefault();
                    return;
                  }

                  const goto = (e.target as HTMLElement).closest(
                    '.synapse-note-goto'
                  ) as HTMLElement | null;
                  const peekBtn = (e.target as HTMLElement).closest(
                    '.synapse-note-peek'
                  ) as HTMLElement | null;
                  const ref = (goto || peekBtn)?.closest(
                    '.synapse-note-ref'
                  ) as HTMLElement | null;
                  const legacy = (e.target as HTMLElement).closest(
                    'a.synapse-wikilink'
                  ) as HTMLAnchorElement | null;
                  const el = ref || legacy;
                  if (!el) return;

                  e.preventDefault();
                  e.stopPropagation();

                  const id = Number(el.dataset.noteId || 0);
                  const crossVaultId = Number(el.dataset.vaultId || 0);
                  const titleHint = String(el.dataset.noteTitle || '').trim();
                  const currentVaultId = Number(vaultId);

                  if (peekBtn && id && onPeekNote) {
                    const peekVault =
                      crossVaultId && crossVaultId !== currentVaultId
                        ? crossVaultId
                        : currentVaultId || crossVaultId;
                    if (peekVault > 0) {
                      onPeekNote({
                        noteId: id,
                        vaultId: peekVault,
                        titleHint: titleHint || undefined,
                      });
                    }
                    return;
                  }

                  if (
                    id &&
                    crossVaultId &&
                    crossVaultId !== currentVaultId &&
                    onOpenCrossVaultNote
                  ) {
                    onOpenCrossVaultNote(crossVaultId, id);
                    return;
                  }
                  if (id && onOpenNote) onOpenNote(id);
                }}
                dangerouslySetInnerHTML={{
                  __html: renderInlineMarkdown(item.text || t('chrome.emptyCheckbox'), notes, linkableVaults),
                }}
              />
              {item.linkedNote &&
                (() => {
                  const target = item.linkedNote;
                  const sameVaultId = resolveNoteId(target, notes);
                  if (sameVaultId && onOpenNote) {
                    return (
                      <button
                        type="button"
                        className="synapse-wikilink shrink-0 max-w-[9rem] truncate rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-medium no-underline"
                        title={t('chrome.openNoteTitle', { name: target })}
                        onClick={() => onOpenNote(sameVaultId)}
                      >
                        {target}
                      </button>
                    );
                  }
                  const cross = target.trim().startsWith('@')
                    ? resolveCrossVaultWikilink(target, linkableVaults)
                    : null;
                  if (cross?.status === 'ok' && onOpenCrossVaultNote) {
                    return (
                      <button
                        type="button"
                        className="synapse-wikilink shrink-0 max-w-[9rem] truncate rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-medium no-underline"
                        title={t('chrome.openNoteTitle', { name: cross.label })}
                        onClick={() => onOpenCrossVaultNote(cross.vaultId, cross.noteId)}
                      >
                        {cross.label}
                      </button>
                    );
                  }
                  if (cross?.status === 'locked') {
                    return (
                      <span
                        className="synapse-wikilink is-locked shrink-0 max-w-[12rem] truncate rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-medium"
                        title={t('chrome.noAccessThisNote')}
                      >
                        {cross.label}
                        <span className="synapse-wikilink-lock ml-1">{t('chrome.noAccess')}</span>
                      </span>
                    );
                  }
                  return (
                    <span
                      className="synapse-wikilink is-missing shrink-0 max-w-[9rem] truncate rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] font-medium"
                      title={t('chrome.missingNoteTitle', { name: target })}
                    >
                      {target}
                    </span>
                  );
                })()}
              {item.pmTaskId ? (
                <a
                  href={item.openUrl || '#'}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0 text-[10px] text-[var(--accent-soft)] no-underline"
                  title={t('chrome.openInMyelin')}
                >
                  Myelin #{item.pmTaskId}
                </a>
              ) : (
                !readOnly &&
                !pullOnly &&
                hasProject &&
                !item.checked && (
                  <button
                    type="button"
                    className="shrink-0 text-[10px] font-medium text-[var(--accent-soft)] disabled:opacity-40"
                    disabled={busy}
                    title={t('chrome.linkOrCreateMyelinTaskTitle')}
                    onClick={() => setChooserItem(item)}
                  >
                    {t('chrome.linkCreate')}
                  </button>
                )
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
    <AiTodosReviewModal
      open={aiModalOpen}
      bodyMarkdown={body}
      existing={aiExisting}
      proposed={aiProposed}
      busy={aiBusy}
      error={aiError}
      onClose={() => {
        if (!aiBusy) setAiModalOpen(false);
      }}
      onApply={applyAiTodos}
    />
    <LinkOrCreatePmTaskModal
      open={chooserItem != null}
      vaultId={vaultId}
      checkboxLabel={chooserItem?.text || ''}
      busy={busy}
      onClose={() => {
        if (!busy) setChooserItem(null);
      }}
      onCreate={async () => {
        if (chooserItem) await createTask(chooserItem);
      }}
      onLink={async (pmTaskId, pmProjectId) => {
        if (chooserItem) await linkTask(chooserItem, pmTaskId, pmProjectId);
      }}
    />
    <LinkOrCreatePmTaskModal
      open={noteChooserOpen}
      vaultId={vaultId}
      checkboxLabel={noteTitle || t('chrome.noteTaskLabel')}
      busy={busy}
      onClose={() => {
        if (!busy) setNoteChooserOpen(false);
      }}
      onCreate={async () => {
        await createNoteTask(false);
      }}
      onLink={async (pmTaskId, pmProjectId) => {
        await linkNoteTask(pmTaskId, pmProjectId);
      }}
    />
    <ConfirmModal
      open={removedSubtasksPending != null && removedSubtasksPending.length > 0}
      title={t('chrome.removedSubtasksTitle')}
      message={t('chrome.removedSubtasksMessage', {
        count: removedSubtasksPending?.length ?? 0,
        names: (removedSubtasksPending || []).map((r) => r.taskName).join(', '),
      })}
      confirmLabel={t('chrome.removedSubtasksDelete')}
      altConfirmLabel={t('chrome.removedSubtasksDetach')}
      cancelLabel={t('common.cancel')}
      danger
      onCancel={() => {
        if (busy) return;
        setRemovedSubtasksPending(null);
        setPendingRemovedAction(undefined);
      }}
      onAltConfirm={() => {
        setPendingRemovedAction('detach');
        setRemovedSubtasksPending(null);
        void createNoteTask(true, 'keep', 'detach');
      }}
      onConfirm={() => {
        setPendingRemovedAction('delete');
        setRemovedSubtasksPending(null);
        void createNoteTask(true, 'keep', 'delete');
      }}
    />
    {(planningChoiceItem || planningBulkPending) && (
      <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4">
        <div className="w-full max-w-md rounded-lg border border-[var(--border)] bg-[var(--panel)] p-4 shadow-xl">
          <h3 className="text-sm font-semibold text-[var(--fg)]">Subtask planning mode</h3>
          <p className="mt-2 text-xs text-[var(--muted)]">
            Parent is budgeted or planned
            {planningParentHours != null ? ` (${planningParentHours}h)` : ''}. Choose how to add
            {planningBulkPending
              ? ' the note checkboxes as Myelin subtasks'
              : ' this checkbox as a Myelin subtask'}
            . Hours come from the note
            {planningBulkPending ? ' checkboxes' : ' checkbox'} — set them before choosing
            Distribute.
          </p>
          <div className="mt-3 flex flex-col gap-2">
            {(
              [
                {
                  action: 'keep' as const,
                  label: 'Keep current planning',
                  hint: 'Lock parent budget; do not change Gantt bars.',
                },
                {
                  action: 'distribute' as const,
                  label: 'Distribute planning',
                  hint: planningBulkPending
                    ? 'Unlinked checkbox hours must cover the parent total; split every allocation header.'
                    : 'Checkbox hours must match the parent total; split every allocation header.',
                },
                ...(!planningHasAllocations
                  ? ([
                      {
                        action: 'rollup' as const,
                        label: 'Recalculate from subtasks (classic)',
                        hint: 'Parent estimate becomes the sum of children. Not available when the parent already has allocations.',
                      },
                    ] as const)
                  : []),
              ] as const
            ).map((option) => (
              <button
                key={option.action}
                type="button"
                disabled={busy}
                className="rounded-md border border-[var(--border)] px-3 py-2 text-left hover:bg-[var(--hover)] disabled:opacity-50"
                onClick={() => {
                  if (planningBulkPending) {
                    void createNoteTask(true, option.action);
                  } else if (planningChoiceItem) {
                    void createTask(planningChoiceItem, option.action);
                  }
                }}
              >
                <span className="block text-sm font-medium text-[var(--fg)]">{option.label}</span>
                <span className="block text-[10px] text-[var(--muted)]">{option.hint}</span>
              </button>
            ))}
          </div>
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              disabled={busy}
              className="text-xs text-[var(--muted)] hover:text-[var(--fg)]"
              onClick={() => {
                setPlanningChoiceItem(null);
                setPlanningBulkPending(false);
                setPlanningParentHours(null);
                setPlanningHasAllocations(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
