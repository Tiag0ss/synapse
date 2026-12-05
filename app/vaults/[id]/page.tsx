'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import MarkdownNoteEditor from '@/components/MarkdownNoteEditor';
import type { LinkableVaultNotes } from '@/lib/notePaths';
import CreateNoteModal, { type CreateItemKind, type SelectedTemplate } from '@/components/CreateNoteModal';
import WhiteboardEditor, {
  type WhiteboardEditorHandle,
} from '@/components/WhiteboardEditor';
import FlowEditor from '@/components/FlowEditor';
import { EMPTY_FLOW_JSON } from '@/lib/flowDocument';
import { isCanvasKind, isFlowKind, normalizeNoteKind } from '@/lib/noteKinds';
import QuickSwitcher from '@/components/QuickSwitcher';
import { pushRecentNoteId } from '@/lib/recentNotes';
import NoteGraphMindmap, { type GraphNode } from '@/components/NoteGraphMindmap';
import RevisionDiffModal, {
  type PartialRestorePatch,
  type RevisionSnapshot,
} from '@/components/RevisionDiffModal';
import NoteConflictModal from '@/components/NoteConflictModal';
import NotePresenceBanner from '@/components/NotePresenceBanner';
import {
  noteUpdatedAtIso,
  type NoteConflictLocalDraft,
  type NoteConflictServerSnapshot,
} from '@/lib/noteConflict';
import { useNotePresence } from '@/lib/useNotePresence';
import VaultOptionsModal from '@/components/VaultOptionsModal';
import VaultPmSettingsModal from '@/components/VaultPmSettingsModal';
import NoteTasksPanel from '@/components/NoteTasksPanel';
import NoteAttachmentsPanel from '@/components/NoteAttachmentsPanel';
import NoteExportModal from '@/components/NoteExportModal';
import NoteShareModal from '@/components/NoteShareModal';
import NotesFolderTree from '@/components/NotesFolderTree';
import NoteIconPicker from '@/components/NoteIconPicker';
import VaultSwitcher, { rememberLastVault } from '@/components/VaultSwitcher';
import { noteLeafName, resolveNoteId } from '@/lib/notePaths';
import { normalizeNoteIcon, type NoteIconId } from '@/lib/noteIcons';
import { applyNoteTemplateBody } from '@/lib/noteTemplates';
import ConfirmModal from '@/components/ConfirmModal';
import AppUserMenu from '@/components/AppUserMenu';
import AppToast from '@/components/AppToast';
import PmSsoBanner from '@/components/PmSsoBanner';
import FlashcardsStudy from '@/components/FlashcardsStudy';
import NotePeekModal, { type NotePeekTarget } from '@/components/NotePeekModal';
import { invalidateBoardEmbedCache } from '@/components/BoardEmbedPortals';
import type { FoldCard } from '@/lib/extractFoldCards';
import { useIsLgUp } from '@/lib/useMediaQuery';
import { useI18n } from '@/lib/i18n/provider';
import {
  isUnauthorizedResponse,
  redirectToLogin,
} from '@/lib/sessionAuth';

interface NoteListItem {
  Id: number;
  Path: string;
  Title: string;
  Visibility?: string | null;
  PmTaskId?: number | null;
  Icon?: string | null;
  Kind?: string | null;
}

interface Revision {
  RevisionNumber: number;
  Title: string;
  CreatedAt: string;
  Source?: 'manual' | 'auto' | 'refresh';
}

interface Backlink {
  Id: number;
  Title: string;
  Path: string;
  Kind: string;
  VaultId?: number;
  VaultSlug?: string | null;
  VaultName?: string | null;
  Restricted?: boolean;
}

type CenterMode = 'editor' | 'mindmap' | 'flashcards';

function FullMindmapPane({
  graph,
  graphToken,
  selectedId,
  onOpenNote,
}: {
  graph: {
    nodes: GraphNode[];
    edges: Array<{ FromNoteId: number; ToNoteId: number; Kind: string }>;
  };
  graphToken: number;
  selectedId: number | null;
  onOpenNote: (id: number, node: GraphNode) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(520);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setHeight(Math.max(360, el.clientHeight));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={boxRef} className="min-h-0 flex-1">
        <NoteGraphMindmap
          nodes={graph.nodes}
          edges={graph.edges}
          height={height}
          focusId={selectedId}
          variant="full"
          reloadToken={graphToken}
          onNodeClick={onOpenNote}
        />
      </div>
    </div>
  );
}

export default function VaultWorkspacePage() {
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();
  const vaultId = String(params.id);
  const { t } = useI18n();
  const deepNoteOpenedRef = useRef(false);

  const [notes, setNotes] = useState<NoteListItem[]>([]);
  const [linkableVaults, setLinkableVaults] = useState<LinkableVaultNotes[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [boardJson, setBoardJson] = useState<string | null>(null);
  const [itemKind, setItemKind] = useState<CreateItemKind>('note');
  const [noteIcon, setNoteIcon] = useState<NoteIconId | null>(null);
  const [visibility, setVisibility] = useState<string>('');
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [references, setReferences] = useState<Backlink[]>([]);
  const [graph, setGraph] = useState<{
    nodes: GraphNode[];
    edges: Array<{ FromNoteId: number; ToNoteId: number; Kind: string }>;
  } | null>(null);
  const [graphToken, setGraphToken] = useState(0);
  const [q, setQ] = useState('');
  const [status, setStatusState] = useState('');
  const [statusNonce, setStatusNonce] = useState(0);
  const setStatus = useCallback((msg: string) => {
    setStatusState(msg);
    if (msg.trim()) setStatusNonce((n) => n + 1);
  }, []);
  const [vaultMeta, setVaultMeta] = useState<{
    Name?: string;
    PmProjectId?: number | null;
    PmProjectName?: string | null;
    PmProjectOpenUrl?: string | null;
    PmOrganizationId?: number | null;
    PmAutoAssignOnCreate?: number | boolean | null;
    PmDefaultSprintId?: number | null;
    slug?: string;
    AllowPublicPages?: number | boolean;
    DefaultVisibility?: string;
    AccessRole?: 'owner' | 'edit' | 'read';
    IsPersonalWork?: number | boolean;
    HubNoteId?: number | null;
  }>({});
  const [createOpen, setCreateOpen] = useState(false);
  const [createFromTextOpen, setCreateFromTextOpen] = useState(false);
  const [createFromTextTitle, setCreateFromTextTitle] = useState('');
  const [createFromTextElementId, setCreateFromTextElementId] = useState<string | null>(null);
  const whiteboardRef = useRef<WhiteboardEditorHandle | null>(null);
  const [vaultOptionsOpen, setVaultOptionsOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [centerMode, setCenterMode] = useState<CenterMode>('editor');
  const [boardMaximized, setBoardMaximized] = useState(false);
  const [peekTarget, setPeekTarget] = useState<NotePeekTarget | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const isLgUp = useIsLgUp();
  const mindmapFull = centerMode === 'mindmap';
  const isWhiteboard = itemKind === 'whiteboard';
  const isFlow = itemKind === 'flow';
  const isCanvas = isCanvasKind(itemKind);
  const boardFull = isCanvas && boardMaximized && centerMode === 'editor';
  const chromeFull = mindmapFull || boardFull;

  const [vaultFoldCards, setVaultFoldCards] = useState<FoldCard[]>([]);
  const [flashcardsLoading, setFlashcardsLoading] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffRestoring, setDiffRestoring] = useState(false);
  const [diffApplying, setDiffApplying] = useState(false);
  const [diffRevision, setDiffRevision] = useState<RevisionSnapshot | null>(null);
  const [pmTasksOpen, setPmTasksOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [flashShare, setFlashShare] = useState<{
    noteId: number;
    foldFront: string;
    title: string;
    visibility: string | null;
  } | null>(null);
  const [vaultOptionsTab, setVaultOptionsTab] = useState<
    'links' | 'share' | 'pm' | 'vault' | 'trash' | undefined
  >(undefined);
  const [diffRevNumber, setDiffRevNumber] = useState<number | null>(null);
  const [zipImporting, setZipImporting] = useState(false);
  const [zipOverwriteOpen, setZipOverwriteOpen] = useState(false);
  const [pendingZipBase64, setPendingZipBase64] = useState<string | null>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  /** Shared with editor preview — filled by NoteTasksPanel (single /checkboxes fetch). */
  const [plannerLinks, setPlannerLinks] = useState<
    Array<{
      markerId: string | null;
      openUrl: string | null;
      pmTaskId?: number | null;
      statusName?: string | null;
      statusTone?: 'todo' | 'progress' | 'done' | 'cancelled' | null;
    }>
  >([]);
  const [editorInsertRequest, setEditorInsertRequest] = useState<{
    id: number;
    snippet: string;
  } | null>(null);
  const [attachmentsRefresh, setAttachmentsRefresh] = useState(0);
  const [hubRefreshing, setHubRefreshing] = useState(false);
  const [hubLinkBusy, setHubLinkBusy] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState({
    title: '',
    body: '',
    boardJson: null as string | null,
    visibility: '',
    icon: null as NoteIconId | null,
  });
  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle');
  const [pendingSwitchId, setPendingSwitchId] = useState<number | null>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipNextAutosaveRef = useRef(false);
  /** Last known Notes.UpdatedAt for optimistic concurrency. */
  const [noteUpdatedAt, setNoteUpdatedAt] = useState<string | null>(null);
  const [conflictServer, setConflictServer] = useState<NoteConflictServerSnapshot | null>(null);
  const [conflictDraft, setConflictDraft] = useState<NoteConflictLocalDraft | null>(null);
  const [conflictSaving, setConflictSaving] = useState(false);
  const [softLockConfirmOpen, setSoftLockConfirmOpen] = useState(false);

  const noteIndex = useMemo(
    () =>
      notes.map((n) => ({
        id: n.Id,
        title: n.Title,
        path: n.Path,
        kind: n.Kind || 'note',
        visibility: n.Visibility ?? null,
      })),
    [notes]
  );

  const HISTORY_PREVIEW = 5;
  const visibleRevisions = historyExpanded ? revisions : revisions.slice(0, HISTORY_PREVIEW);

  const effectiveNoteVisibility = (visibility || vaultMeta.DefaultVisibility || 'private').toLowerCase();
  const accessRole = vaultMeta.AccessRole || 'owner';
  const canEdit = accessRole === 'owner' || accessRole === 'edit';
  const isOwner = accessRole === 'owner';
  const { peers: presencePeers, softLock, nowMs: presenceNowMs } = useNotePresence({
    vaultId,
    noteId: selectedId,
    claimFocus: canEdit,
    enabled: selectedId != null,
  });
  const isPersonalWork = Number(vaultMeta.IsPersonalWork || 0) === 1;
  const hubNoteId =
    vaultMeta.HubNoteId != null
      ? Number(vaultMeta.HubNoteId)
      : notes.find((n) => n.Path === 'planner/overview.md')?.Id ?? null;
  const isHubNote = selectedId != null && hubNoteId != null && selectedId === hubNoteId;
  const notePublicUrl =
    !isCanvas &&
    vaultMeta.slug &&
    selectedId &&
    Number(vaultMeta.AllowPublicPages) === 1 &&
    (effectiveNoteVisibility === 'public' ||
      effectiveNoteVisibility === 'unlisted' ||
      effectiveNoteVisibility === 'authenticated')
      ? `/w/${vaultMeta.slug}?n=${selectedId}`
      : null;

  const dirty =
    selectedId != null &&
    canEdit &&
    (title !== savedSnapshot.title ||
      (isCanvas
        ? boardJson !== savedSnapshot.boardJson
        : body !== savedSnapshot.body) ||
      visibility !== savedSnapshot.visibility ||
      noteIcon !== savedSnapshot.icon);

  useEffect(() => {
    if (!dirty) {
      if (saveState === 'dirty') setSaveState('idle');
      return;
    }
    setSaveState('dirty');
  }, [dirty, saveState]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!dirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const handleUnauthorized = useCallback(() => {
    setStatus(t('status.sessionExpiredSignIn'));
    redirectToLogin();
  }, [t, setStatus]);

  const loadNotes = useCallback(async () => {
    const res = await fetch(`/api/vaults/${vaultId}/notes${q ? `?q=${encodeURIComponent(q)}` : ''}`, {
      credentials: 'include',
    });
    if (isUnauthorizedResponse(res)) {
      handleUnauthorized();
      return;
    }
    const data = await res.json();
    setNotes(data.data || []);
  }, [vaultId, q, handleUnauthorized]);

  const loadLinkableVaults = useCallback(async () => {
    const res = await fetch('/api/vaults/linkable-notes', { credentials: 'include' });
    if (isUnauthorizedResponse(res)) {
      handleUnauthorized();
      return;
    }
    const data = await res.json();
    if (res.ok) setLinkableVaults(Array.isArray(data.data) ? data.data : []);
  }, [handleUnauthorized]);

  const loadVault = useCallback(async () => {
    const res = await fetch(`/api/vaults/${vaultId}`, { credentials: 'include' });
    if (isUnauthorizedResponse(res)) {
      handleUnauthorized();
      return;
    }
    const data = await res.json();
    if (data.data) setVaultMeta(data.data);
  }, [vaultId, handleUnauthorized]);

  const loadGraph = useCallback(async () => {
    const res = await fetch(`/api/vaults/${vaultId}/graph`, { credentials: 'include' });
    if (isUnauthorizedResponse(res)) {
      handleUnauthorized();
      return;
    }
    const data = await res.json();
    if (res.ok) {
      setGraph(data.data || { nodes: [], edges: [] });
      setGraphToken((n) => n + 1);
    }
  }, [vaultId, handleUnauthorized]);

  useEffect(() => {
    void loadVault();
    void loadGraph();
    void loadLinkableVaults();
  }, [loadVault, loadGraph, loadLinkableVaults]);

  /** Catch idle session expiry when returning to the tab. */
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      void (async () => {
        try {
          const res = await fetch('/api/auth/me', { credentials: 'include' });
          if (isUnauthorizedResponse(res)) handleUnauthorized();
        } catch {
          /* network blip — ignore */
        }
      })();
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [handleUnauthorized]);

  useEffect(() => {
    if (vaultId) rememberLastVault(vaultId);
  }, [vaultId]);

  // notes load via debounced q effect

  const openNote = async (id: number, opts?: { force?: boolean }) => {
    if (!opts?.force && dirty && selectedId != null && selectedId !== id) {
      setPendingSwitchId(id);
      return;
    }
    const res = await fetch(`/api/vaults/${vaultId}/notes/${id}`, { credentials: 'include' });
    if (isUnauthorizedResponse(res)) {
      handleUnauthorized();
      return;
    }
    const data = await res.json();
    if (!res.ok) return;
    const n = data.data;
    pushRecentNoteId(vaultId, Number(n.Id));
    skipNextAutosaveRef.current = true;
    setSelectedId(n.Id);
    setPlannerLinks([]);
    setTitle(n.Title);
    const kind = normalizeNoteKind(n.Kind) as CreateItemKind;
    setItemKind(kind);
    const nextBody = n.BodyMarkdown || '';
    const nextBoard = isCanvasKind(kind)
      ? n.BoardJson != null
        ? String(n.BoardJson)
        : isFlowKind(kind)
          ? EMPTY_FLOW_JSON
          : JSON.stringify({
              type: 'excalidraw',
              version: 2,
              source: 'synapse',
              elements: [],
              appState: { viewBackgroundColor: '#0a0e13', theme: 'dark' },
              files: {},
            })
      : null;
    setBody(nextBody);
    setBoardJson(nextBoard);
    setVisibility(n.Visibility || '');
    const icon = normalizeNoteIcon(n.Icon);
    setNoteIcon(icon);
    setSavedSnapshot({
      title: String(n.Title || ''),
      body: String(nextBody),
      boardJson: nextBoard,
      visibility: String(n.Visibility || ''),
      icon,
    });
    setNoteUpdatedAt(noteUpdatedAtIso(n.UpdatedAt));
    setConflictServer(null);
    setConflictDraft(null);
    setSaveState('idle');
    setCenterMode('editor');
    setBoardMaximized(false);
    setNotesOpen(false);
    setContextOpen(false);
    setMoreOpen(false);
    setHistoryExpanded(false);
    const [revRes, blRes] = await Promise.all([
      fetch(`/api/vaults/${vaultId}/notes/${id}/revisions`, { credentials: 'include' }),
      fetch(`/api/vaults/${vaultId}/notes/${id}/backlinks`, { credentials: 'include' }),
    ]);
    setRevisions((await revRes.json()).data || []);
    const blData = (await blRes.json()).data;
    if (Array.isArray(blData)) {
      setBacklinks(blData);
      setReferences([]);
    } else {
      setBacklinks(blData?.backlinks || []);
      setReferences(blData?.references || []);
    }
    // Keep URL in sync so refresh reopens this note (same idea as public wiki `?n=`).
    const url = new URL(window.location.href);
    if (url.searchParams.get('note') !== String(n.Id)) {
      url.searchParams.set('note', String(n.Id));
      window.history.replaceState({}, '', url.toString());
    }
  };

  // Deep-link: /vaults/:id?note=:noteId (PM links + refresh after openNote URL sync)
  useEffect(() => {
    deepNoteOpenedRef.current = false;
  }, [vaultId]);

  useEffect(() => {
    if (deepNoteOpenedRef.current) return;
    const noteParam = searchParams.get('note');
    if (!noteParam) return;
    const noteId = Number(noteParam);
    if (!Number.isFinite(noteId) || noteId <= 0) return;
    deepNoteOpenedRef.current = true;
    void openNote(noteId, { force: true });
     
  }, [searchParams, vaultId]);

  const saveNote = async (opts?: {
    reason?: 'manual' | 'auto';
    title?: string;
    body?: string;
    boardJson?: string | null;
    visibility?: string;
    icon?: NoteIconId | null;
    overwriteConflict?: boolean;
    /** Skip soft-lock confirm (user already accepted). */
    ignoreSoftLock?: boolean;
    /** When set, skip opening a new conflict modal (already resolving one). */
    expectedUpdatedAt?: string | null;
  }) => {
    if (!selectedId || !canEdit) return false;
    if (conflictServer && !opts?.overwriteConflict) return false;
    const reason = opts?.reason || 'manual';
    // Soft lock: pause autosave; warn on manual save until user confirms.
    if (softLock && !opts?.ignoreSoftLock) {
      if (reason === 'auto') return false;
      setSoftLockConfirmOpen(true);
      return false;
    }
    const nextTitle = opts?.title ?? title;
    const nextBody = opts?.body ?? body;
    const nextBoard = opts?.boardJson !== undefined ? opts.boardJson : boardJson;
    const nextVisibility = opts?.visibility ?? visibility;
    const nextIcon = opts?.icon !== undefined ? opts.icon : noteIcon;
    const expected =
      opts?.expectedUpdatedAt !== undefined ? opts.expectedUpdatedAt : noteUpdatedAt;
    setSaveState('saving');
    setStatus(reason === 'auto' ? t('status.autosaving') : t('chrome.saving'));
    const payload =
      isCanvas
        ? {
            title: nextTitle,
            boardJson: nextBoard,
            visibility: nextVisibility || null,
            icon: nextIcon,
            revisionSource: reason,
            ...(expected ? { expectedUpdatedAt: expected } : {}),
            ...(opts?.overwriteConflict ? { overwriteConflict: true } : {}),
          }
        : {
            title: nextTitle,
            bodyMarkdown: nextBody,
            visibility: nextVisibility || null,
            icon: nextIcon,
            revisionSource: reason,
            ...(expected ? { expectedUpdatedAt: expected } : {}),
            ...(opts?.overwriteConflict ? { overwriteConflict: true } : {}),
          };
    const res = await fetch(`/api/vaults/${vaultId}/notes/${selectedId}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (isUnauthorizedResponse(res)) {
      setSaveState('error');
      handleUnauthorized();
      return false;
    }
    if (res.status === 409 && data?.code === 'note_conflict' && data?.data) {
      const server = data.data as NoteConflictServerSnapshot;
      setConflictServer({
        ...server,
        updatedAt: noteUpdatedAtIso(server.updatedAt) || String(server.updatedAt || ''),
        kind: normalizeNoteKind(server.kind) as CreateItemKind,
      });
      setConflictDraft({
        title: nextTitle,
        bodyMarkdown: nextBody,
        boardJson: nextBoard,
        visibility: nextVisibility,
        icon: nextIcon,
      });
      setSaveState('error');
      setStatus(t('status.noteConflictDetected'));
      return false;
    }
    if (!res.ok) {
      setSaveState('error');
      setStatus(data.message || t('status.saveFailed'));
      return false;
    }
    const savedBody =
      !isCanvas &&
      data.data &&
      typeof data.data.bodyMarkdown === 'string'
        ? String(data.data.bodyMarkdown)
        : nextBody;
    if (savedBody !== nextBody) {
      setBody(savedBody);
    }
    if (opts?.title !== undefined) setTitle(nextTitle);
    if (opts?.visibility !== undefined) setVisibility(nextVisibility);
    if (opts?.icon !== undefined) setNoteIcon(nextIcon);
    if (opts?.boardJson !== undefined) setBoardJson(nextBoard);
    setSavedSnapshot({
      title: nextTitle,
      body: savedBody,
      boardJson: nextBoard,
      visibility: nextVisibility,
      icon: nextIcon,
    });
    const nextUpdatedAt = noteUpdatedAtIso(data.data?.updatedAt);
    if (nextUpdatedAt) setNoteUpdatedAt(nextUpdatedAt);
    setConflictServer(null);
    setConflictDraft(null);
    setSaveState('saved');
    setStatus(reason === 'auto' ? t('status.autosaved') : t('status.saved'));
    await loadNotes();
    // Refresh revisions / references quietly without resetting editor cursor
    const [revRes, blRes] = await Promise.all([
      fetch(`/api/vaults/${vaultId}/notes/${selectedId}/revisions`, { credentials: 'include' }),
      fetch(`/api/vaults/${vaultId}/notes/${selectedId}/backlinks`, { credentials: 'include' }),
    ]);
    if (revRes.ok) setRevisions((await revRes.json()).data || []);
    if (blRes.ok) {
      const blData = (await blRes.json()).data;
      if (Array.isArray(blData)) {
        setBacklinks(blData);
        setReferences([]);
      } else {
        setBacklinks(blData?.backlinks || []);
        setReferences(blData?.references || []);
      }
    }
    if (reason === 'manual') await loadGraph();
    if (isCanvas && selectedId) {
      invalidateBoardEmbedCache(selectedId, Number(vaultId));
    }
    return true;
  };

  const applyServerBody = useCallback((next: string, meta?: { updatedAt?: string | null }) => {
    skipNextAutosaveRef.current = true;
    setBody(next);
    setSavedSnapshot((s) => ({ ...s, body: next }));
    const nextAt = noteUpdatedAtIso(meta?.updatedAt);
    if (nextAt) setNoteUpdatedAt(nextAt);
  }, []);

  const resolveConflictTakeServer = useCallback(() => {
    if (!conflictServer) return;
    skipNextAutosaveRef.current = true;
    const icon = normalizeNoteIcon(conflictServer.icon);
    setTitle(conflictServer.title);
    setBody(conflictServer.bodyMarkdown);
    setBoardJson(conflictServer.boardJson);
    setVisibility(conflictServer.visibility || '');
    setNoteIcon(icon);
    setSavedSnapshot({
      title: conflictServer.title,
      body: conflictServer.bodyMarkdown,
      boardJson: conflictServer.boardJson,
      visibility: conflictServer.visibility || '',
      icon,
    });
    setNoteUpdatedAt(noteUpdatedAtIso(conflictServer.updatedAt));
    setConflictServer(null);
    setConflictDraft(null);
    setSaveState('idle');
    setStatus(t('status.saved'));
  }, [conflictServer, t]);

  const resolveConflictKeepMine = useCallback(async () => {
    if (!conflictServer || !conflictDraft) return;
    setConflictSaving(true);
    try {
      const ok = await saveNote({
        reason: 'manual',
        title: conflictDraft.title,
        body: conflictDraft.bodyMarkdown,
        boardJson: conflictDraft.boardJson,
        visibility: conflictDraft.visibility,
        icon: normalizeNoteIcon(conflictDraft.icon),
        overwriteConflict: true,
        expectedUpdatedAt: conflictServer.updatedAt,
      });
      if (ok) {
        setTitle(conflictDraft.title);
        setBody(conflictDraft.bodyMarkdown);
        setBoardJson(conflictDraft.boardJson);
        setVisibility(conflictDraft.visibility);
        setNoteIcon(normalizeNoteIcon(conflictDraft.icon));
      }
    } finally {
      setConflictSaving(false);
    }
  }, [conflictServer, conflictDraft, title, body, boardJson, visibility, noteIcon, vaultId, selectedId, itemKind]);

  const resolveConflictSaveMerged = useCallback(async () => {
    if (!conflictServer || !conflictDraft) return;
    setConflictSaving(true);
    try {
      const ok = await saveNote({
        reason: 'manual',
        title: conflictDraft.title,
        body: conflictDraft.bodyMarkdown,
        boardJson: conflictDraft.boardJson,
        visibility: conflictDraft.visibility,
        icon: normalizeNoteIcon(conflictDraft.icon),
        overwriteConflict: true,
        expectedUpdatedAt: conflictServer.updatedAt,
      });
      if (ok) {
        setTitle(conflictDraft.title);
        setBody(conflictDraft.bodyMarkdown);
        setBoardJson(conflictDraft.boardJson);
        setVisibility(conflictDraft.visibility);
        setNoteIcon(normalizeNoteIcon(conflictDraft.icon));
      }
    } finally {
      setConflictSaving(false);
    }
  }, [conflictServer, conflictDraft, title, body, boardJson, visibility, noteIcon, vaultId, selectedId, itemKind]);

  const onBoardChange = useCallback((next: string) => {
    setBoardJson(next);
  }, []);

  /** Client rewrite (e.g. Recalculate estimates) — update editor and persist immediately. */
  const commitLocalBody = useCallback(
    async (next: string) => {
      if (!selectedId || !canEdit || isCanvas) return false;
      setBody(next);
      return saveNote({ reason: 'manual', body: next });
    },
     
    [selectedId, canEdit, title, visibility, noteIcon, vaultId, itemKind]
  );

  const ensureNoteSaved = useCallback(async () => {
    if (!selectedId || !canEdit) return true;
    if (!dirty) return true;
    return saveNote({ reason: 'manual' });
  }, [selectedId, canEdit, dirty, title, body, boardJson, visibility, noteIcon, vaultId, itemKind]);

  const applyPartialRestore = async (patch: PartialRestorePatch) => {
    if (!selectedId || !canEdit || diffApplying || diffRestoring || isCanvas) return;
    const nextTitle = patch.title ?? title;
    const nextBody = patch.bodyMarkdown ?? body;
    const nextVisibility = patch.visibility !== undefined ? patch.visibility : visibility;
    setDiffApplying(true);
    try {
      if (patch.title !== undefined) setTitle(patch.title);
      if (patch.bodyMarkdown !== undefined) setBody(patch.bodyMarkdown);
      if (patch.visibility !== undefined) setVisibility(patch.visibility);
      const ok = await saveNote({
        reason: 'manual',
        title: nextTitle,
        body: nextBody,
        visibility: nextVisibility,
      });
      if (ok) setStatus(t('chrome.toastRestoredChange'));
    } finally {
      setDiffApplying(false);
    }
  };

  // Debounced autosave
  useEffect(() => {
    if (!canEdit || !selectedId) return;
    if (!dirty) {
      // openNote / snapshot reset sets skipNext while dirty=false; clear it so the
      // next real edit is not swallowed (otherwise autosave never schedules again).
      skipNextAutosaveRef.current = false;
      return;
    }
    if (skipNextAutosaveRef.current) {
      skipNextAutosaveRef.current = false;
      return;
    }
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(() => {
      void saveNote({ reason: 'auto' });
    }, 2500);
    return () => {
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
     
  }, [title, body, boardJson, visibility, noteIcon, selectedId, canEdit, dirty, itemKind]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (quickOpen) {
          setQuickOpen(false);
          return;
        }
        if (boardMaximized) {
          setBoardMaximized(false);
          return;
        }
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 's') {
        e.preventDefault();
        if (canEdit && selectedId) void saveNote({ reason: 'manual' });
      } else if (k === 'o') {
        e.preventDefault();
        setQuickOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
     
  }, [canEdit, selectedId, title, body, visibility, noteIcon, quickOpen, boardMaximized]);

  // Debounce title/path/body search filter
  useEffect(() => {
    const t = window.setTimeout(() => {
      void loadNotes();
    }, q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [q, loadNotes]);

  const createNote = async (
    name: string,
    opts?: {
      linkFromNoteId?: number | null;
      skipOpen?: boolean;
      template?: SelectedTemplate;
      kind?: CreateItemKind;
      /** Create in another vault (e.g. missing `[[@slug/note]]`). */
      targetVaultId?: number;
    }
  ): Promise<number | null> => {
    setCreateOpen(false);
    setCreateFromTextOpen(false);
    const trimmed = name.trim();
    if (!trimmed) return null;

    const kind = opts?.kind || 'note';
    const linkFromNoteId = opts?.linkFromNoteId ?? null;
    const skipOpen = Boolean(opts?.skipOpen);
    const destVaultId = opts?.targetVaultId ? Number(opts.targetVaultId) : Number(vaultId);
    const isCrossVault = destVaultId !== Number(vaultId);
    const bodyMarkdown =
      kind === 'whiteboard' || kind === 'flow'
        ? `# ${noteLeafName(trimmed)}\n\n`
        : opts?.template
          ? applyNoteTemplateBody(opts.template.bodyMarkdown, noteLeafName(trimmed))
          : applyNoteTemplateBody(`# {{title}}\n\n`, noteLeafName(trimmed));

    const rebuildSourceGraph = async () => {
      if (!linkFromNoteId) return;
      await fetch(`/api/vaults/${vaultId}/notes/${linkFromNoteId}/rebuild-graph`, {
        method: 'POST',
        credentials: 'include',
      }).catch(() => null);
    };

    if (kind === 'note' && !isCrossVault) {
      const existingId = noteIndex.find(
        (n) =>
          n.title.replace(/\\/g, '/').toLowerCase() === trimmed.replace(/\\/g, '/').toLowerCase() ||
          n.path.replace(/\.md$/i, '').replace(/\\/g, '/').toLowerCase() ===
            trimmed.replace(/\.md$/i, '').replace(/\\/g, '/').toLowerCase()
      )?.id;
      if (existingId) {
        await rebuildSourceGraph();
        await loadGraph();
        if (!skipOpen) await openNote(existingId);
        return existingId;
      }
    } else if (kind === 'note' && isCrossVault) {
      const destNotes =
        linkableVaults.find((v) => v.vaultId === destVaultId)?.notes || [];
      const existingRemote = resolveNoteId(trimmed, destNotes);
      if (existingRemote) {
        await rebuildSourceGraph();
        void loadLinkableVaults();
        if (!skipOpen) router.push(`/vaults/${destVaultId}?note=${existingRemote}`);
        return existingRemote;
      }
    }

    const res = await fetch(`/api/vaults/${destVaultId}/notes`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: trimmed,
        bodyMarkdown,
        kind,
        ...(!isCrossVault && linkFromNoteId ? { linkFromNoteId } : {}),
      }),
    });
    const data = await res.json();
    if (res.status === 409 && data.data?.id) {
      const existingId = Number(data.data.id);
      if (isCrossVault) {
        await rebuildSourceGraph();
        void loadLinkableVaults();
        if (!skipOpen) router.push(`/vaults/${destVaultId}?note=${existingId}`);
        return existingId;
      }
      await loadNotes();
      await loadGraph();
      if (!skipOpen) await openNote(existingId);
      return existingId;
    }
    if (!res.ok) {
      setStatus(data.message || t('status.createFailed'));
      throw new Error(data.message || t('status.createFailed'));
    }

    const newId = Number(data.data.id);
    const newPath = String(data.data.path || `${trimmed}.md`);
    const newTitle = String(data.data.title || trimmed);
    const newKind = String(data.data.kind || kind);

    if (isCrossVault) {
      setStatus(t('status.createdInOtherVault', { title: trimmed }));
      await rebuildSourceGraph();
      void loadLinkableVaults();
      await loadGraph();
      if (!skipOpen) router.push(`/vaults/${destVaultId}?note=${newId}`);
      return newId;
    }

    setNotes((prev) => {
      if (prev.some((n) => n.Id === newId)) return prev;
      return [
        ...prev,
        {
          Id: newId,
          Path: newPath,
          Title: newTitle,
          Visibility: null,
          PmTaskId: null,
          Icon: null,
          Kind: newKind,
        },
      ];
    });

    setStatus(t('chrome.createdNamedNote', { title: trimmed }));
    await loadNotes();
    await loadGraph();
    if (!skipOpen) await openNote(newId, { force: true });
    return newId;
  };

  const refreshHubTasks = async () => {
    if (!canEdit || !isPersonalWork) return;
    setHubRefreshing(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/planner-overview/refresh`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.message || t('chrome.toastRefreshMyelinFailed'));
        return;
      }
      const added = Number(data.data?.added || 0);
      const removed = Number(data.data?.removed || 0);
      const updated = Number(data.data?.updated || 0);
      setStatus(t('status.tasksUpdatedHub', { added, removed, updated }));
      await loadNotes();
      const noteId = Number(data.data?.noteId || hubNoteId || 0);
      if (noteId && (isHubNote || selectedId == null)) {
        await openNote(noteId, { force: true });
      } else if (isHubNote && selectedId) {
        await openNote(selectedId, { force: true });
      }
    } catch {
      setStatus(t('chrome.toastRefreshMyelinFailed'));
    } finally {
      setHubRefreshing(false);
    }
  };

  const linkSelectedToHub = async () => {
    if (!canEdit || !isPersonalWork || !selectedId || isHubNote) return;
    setHubLinkBusy(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/planner-overview/link-note`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId: selectedId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.message || t('chrome.toastLinkMyWorkFailed'));
        return;
      }
      setStatus(t('chrome.toastLinkedMyWork'));
      await loadGraph();
    } catch {
      setStatus(t('chrome.toastLinkMyWorkFailed'));
    } finally {
      setHubLinkBusy(false);
    }
  };

  const deleteNote = async () => {
    if (!selectedId || !canEdit) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${selectedId}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.message || t('chrome.deleteFailed'));
        return;
      }
      setDeleteOpen(false);
      const wasCanvas = isCanvas;
      setSelectedId(null);
      setTitle('');
      setBody('');
      setBoardJson(null);
      setItemKind('note');
      setNoteIcon(null);
      setVisibility('');
      setSavedSnapshot({ title: '', body: '', boardJson: null, visibility: '', icon: null });
      setSaveState('idle');
      setRevisions([]);
      setBacklinks([]);
      setReferences([]);
      setStatus(wasCanvas ? t('status.whiteboardMovedTrash') : t('status.noteMovedTrash'));
      await loadNotes();
      await loadGraph();
    } finally {
      setDeleting(false);
    }
  };

  const openRevisionDiff = async (rev: number) => {
    if (!selectedId) return;
    setDiffRevNumber(rev);
    setDiffOpen(true);
    setDiffLoading(true);
    setDiffRevision(null);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${selectedId}/revisions/${rev}`, {
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.message || t('status.couldNotLoadRevision'));
        setDiffOpen(false);
        return;
      }
      const r = data.data;
      setDiffRevision({
        RevisionNumber: Number(r.RevisionNumber),
        Title: String(r.Title || ''),
        Path: String(r.Path || ''),
        BodyMarkdown: String(r.BodyMarkdown || ''),
        Visibility: r.Visibility ? String(r.Visibility) : null,
        CreatedAt: r.CreatedAt ? String(r.CreatedAt) : undefined,
      });
    } finally {
      setDiffLoading(false);
    }
  };

  const restore = async (rev: number) => {
    if (!selectedId) return;
    setDiffRestoring(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${selectedId}/revisions/${rev}/restore`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      setStatus(data.message || (res.ok ? t('status.restored') : t('status.restoreFailed')));
      if (res.ok) {
        setDiffOpen(false);
        setDiffRevision(null);
        await openNote(selectedId);
        await loadGraph();
      }
    } finally {
      setDiffRestoring(false);
    }
  };

  const toggleFullMindmap = () => {
    if (centerMode === 'mindmap') {
      setCenterMode('editor');
      return;
    }
    setBoardMaximized(false);
    void loadGraph().then(() => setCenterMode('mindmap'));
  };

  const toggleBoardMaximize = () => {
    if (!isCanvas) return;
    setCenterMode('editor');
    setBoardMaximized((v) => !v);
    setNotesOpen(false);
    setContextOpen(false);
  };

  const toggleFlashcards = () => {
    if (centerMode === 'flashcards') {
      setCenterMode('editor');
      return;
    }
    setCenterMode('flashcards');
    setFlashcardsLoading(true);
    void (async () => {
      try {
        const res = await fetch(`/api/vaults/${vaultId}/flashcards`, {
          credentials: 'include',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setVaultFoldCards([]);
          setStatus(data.message || t('chrome.toastFlashcardsFailed'));
          return;
        }
        setVaultFoldCards(Array.isArray(data.data?.cards) ? data.data.cards : []);
      } catch {
        setVaultFoldCards([]);
        setStatus(t('chrome.toastFlashcardsFailed'));
      } finally {
        setFlashcardsLoading(false);
      }
    })();
  };

  const openPmTasks = () => {
    if (!vaultMeta.PmProjectId) {
      setStatus(t('chrome.toastLinkMyelinFirst'));
      setVaultOptionsTab('pm');
      setVaultOptionsOpen(true);
      return;
    }
    setPmTasksOpen(true);
  };

  const runZipImport = async (dataBase64: string, overwrite: boolean) => {
    setZipImporting(true);
    setStatus(overwrite ? t('chrome.toastImportingZipOverwrite') : t('chrome.toastImportingZip'));
    try {
      const res = await fetch(`/api/vaults/${vaultId}/import-zip`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataBase64, overwrite }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus(data.message || t('chrome.toastZipImportFailed'));
        return;
      }
      const d = data.data || {};
      setStatus(
        t('chrome.toastImportSummary', {
          created: d.created || 0,
          updated: d.updated || 0,
          skipped: d.skipped || 0,
          images: d.images || 0,
        }) + (d.errors?.length ? ` · ${d.errors.length}` : '')
      );
      await loadNotes();
      await loadGraph();
    } catch {
      setStatus(t('chrome.toastZipImportFailed'));
    } finally {
      setZipImporting(false);
      setPendingZipBase64(null);
    }
  };

  const onZipFileChosen = async (file: File | null) => {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setStatus(t('chrome.toastChooseZip'));
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setStatus(t('chrome.toastZipTooLarge'));
      return;
    }
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error('read failed'));
      reader.readAsDataURL(file);
    });
    setPendingZipBase64(dataBase64);
    setZipOverwriteOpen(true);
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <AppToast message={status} nonce={statusNonce} />
      <header className="relative z-40 shrink-0 border-b border-[var(--border)] bg-[var(--panel)]/95 backdrop-blur-md">
        {/* Mobile: identity row + action strip */}
        <div className="lg:hidden">
          <div className="flex h-12 items-center gap-1.5 px-2.5 pt-[env(safe-area-inset-top)]">
            {!chromeFull && (
              <button
                type="button"
                className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                  notesOpen
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
                }`}
                aria-label={t('chrome.notes')}
                aria-pressed={notesOpen}
                onClick={() => {
                  setNotesOpen((v) => !v);
                  setContextOpen(false);
                  setMoreOpen(false);
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <path
                    d="M4 7h16M4 12h16M4 17h10"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            )}
            <div className="min-w-0 flex-1 px-1">
              <h1 className="truncate text-[15px] font-semibold tracking-tight">
                {vaultMeta.Name || `Vault #${vaultId}`}
              </h1>
              {(accessRole !== 'owner' || saveState === 'dirty' || saveState === 'saving') && (
                <p className="truncate text-[11px] text-[var(--muted)]">
                  {saveState === 'saving'
                    ? t('chrome.saving')
                    : saveState === 'dirty'
                      ? t('chrome.unsaved')
                      : `${accessRole} ${t('chrome.accessSuffix')}`}
                </p>
              )}
            </div>
            {!chromeFull && (
              <button
                type="button"
                className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                  contextOpen
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
                }`}
aria-label={t('chrome.info')}
                aria-pressed={contextOpen}
                onClick={() => {
                  setContextOpen((v) => !v);
                  setNotesOpen(false);
                  setMoreOpen(false);
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.75" />
                  <path
                    d="M12 11v5M12 8h.01"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            )}
            {boardFull && (
              <button
                type="button"
                className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-2)] px-3 text-xs font-medium text-[var(--accent-soft)]"
                onClick={() => toggleBoardMaximize()}
                title={t('chrome.exitMaximize')}
              >
                {t('chrome.close')}
              </button>
            )}
            <div className="relative">
              <button
                type="button"
                className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                  moreOpen
                    ? 'bg-[var(--surface-2)] text-[var(--text)]'
                    : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
                }`}
                aria-label={t('chrome.moreActions')}
                aria-expanded={moreOpen}
                onClick={() => {
                  setMoreOpen((v) => !v);
                  setNotesOpen(false);
                  setContextOpen(false);
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <circle cx="6" cy="12" r="1.6" />
                  <circle cx="12" cy="12" r="1.6" />
                  <circle cx="18" cy="12" r="1.6" />
                </svg>
              </button>
              {moreOpen && (
                <div className="absolute right-0 top-[calc(100%+6px)] z-50 min-w-[12.5rem] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--panel)] py-1 shadow-2xl shadow-black/40">
                  {vaultMeta.slug && Number(vaultMeta.AllowPublicPages) === 1 && (
                    <Link
                      href={`/w/${vaultMeta.slug}`}
                      className="block px-3.5 py-2.5 text-sm text-[var(--text)] no-underline hover:bg-[var(--surface-2)]"
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => setMoreOpen(false)}
                    >
                      {t('chrome.publicWiki')}
                    </Link>
                  )}
                  {isOwner && (
                    <button
                      type="button"
                      className="block w-full px-3.5 py-2.5 text-left text-sm hover:bg-[var(--surface-2)]"
                      onClick={async () => {
                        setMoreOpen(false);
                        const enable = Number(vaultMeta.AllowPublicPages) !== 1;
                        const res = await fetch(`/api/vaults/${vaultId}`, {
                          method: 'PATCH',
                          credentials: 'include',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ allowPublicPages: enable }),
                        });
                        setStatus(
                          res.ok
                            ? enable
                              ? t('status.publicWikiEnabled')
                              : t('status.publicWikiDisabled')
                            : t('status.failedUpdatePublicWiki')
                        );
                        await loadVault();
                      }}
                    >
                      {Number(vaultMeta.AllowPublicPages) === 1
                        ? t('chrome.disablePublicWiki')
                        : t('chrome.enablePublicWiki')}
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      className="block w-full px-3.5 py-2.5 text-left text-sm hover:bg-[var(--surface-2)]"
                      disabled={zipImporting}
                      onClick={() => {
                        setMoreOpen(false);
                        zipInputRef.current?.click();
                      }}
                    >
                      {zipImporting ? t('common.loading') : t('chrome.importZip')}
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      className="block w-full px-3.5 py-2.5 text-left text-sm hover:bg-[var(--surface-2)]"
                      onClick={() => {
                        setMoreOpen(false);
                        openPmTasks();
                      }}
                    >
                      {t('chrome.myelinTasks')}
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="pl-0.5">
              <AppUserMenu dense showSignInWhenGuest />
            </div>
          </div>
          <div className="flex items-center gap-1 border-t border-[var(--border)] bg-[var(--surface)]/40 px-2 py-1.5">
            <button
              type="button"
              className="inline-flex h-9 flex-1 items-center justify-center rounded-lg text-xs font-medium text-[var(--muted)] transition hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
              onClick={() => setQuickOpen(true)}
            >
              {t('chrome.jump')}
            </button>
            {canEdit && (
              <button
                type="button"
                className="inline-flex h-9 flex-1 items-center justify-center rounded-lg bg-[var(--accent)] text-xs font-semibold text-[var(--accent-fg)]"
                onClick={() => setCreateOpen(true)}
              >
                {t('chrome.newNote')}
              </button>
            )}
            <button
              type="button"
              className={`inline-flex h-9 flex-1 items-center justify-center rounded-lg text-xs font-medium transition ${
                centerMode === 'mindmap'
                  ? 'bg-[var(--surface-2)] text-[var(--accent-soft)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
              }`}
              onClick={() => {
                setNotesOpen(false);
                setContextOpen(false);
                setMoreOpen(false);
                void toggleFullMindmap();
              }}
            >
              {centerMode === 'mindmap' ? t('chrome.editor') : t('chrome.mindmap')}
            </button>
            <button
              type="button"
              className={`inline-flex h-9 flex-1 items-center justify-center rounded-lg text-xs font-medium transition ${
                centerMode === 'flashcards'
                  ? 'bg-[var(--surface-2)] text-[var(--accent-soft)]'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]'
              }`}
              onClick={() => {
                setNotesOpen(false);
                setContextOpen(false);
                setMoreOpen(false);
                toggleFlashcards();
              }}
            >
              {centerMode === 'flashcards' ? t('chrome.editor') : t('chrome.cards')}
            </button>
          </div>
        </div>

        {/* Desktop */}
        <div className="hidden items-center gap-3 px-4 py-2.5 lg:flex">
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold tracking-tight">
              {vaultMeta.Name || `Vault #${vaultId}`}
            </h1>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--muted)]">
              {vaultMeta.slug && <span>/{vaultMeta.slug}</span>}
              {accessRole !== 'owner' && (
                <>
                  <span aria-hidden>·</span>
                  <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 capitalize text-[var(--accent-soft)]">
                    {accessRole} {t('chrome.accessSuffix')}
                  </span>
                </>
              )}
              {vaultMeta.slug && Number(vaultMeta.AllowPublicPages) === 1 && (
                <>
                  <span aria-hidden>·</span>
                  <Link
                    href={`/w/${vaultMeta.slug}`}
                    className="text-[var(--accent-soft)] no-underline hover:underline"
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('chrome.publicWiki')}
                  </Link>
                  {isOwner && (
                    <>
                      <span aria-hidden>·</span>
                      <button
                        type="button"
                        className="text-[var(--muted)] hover:text-[var(--danger)] hover:underline"
                        onClick={async () => {
                          const res = await fetch(`/api/vaults/${vaultId}`, {
                            method: 'PATCH',
                            credentials: 'include',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ allowPublicPages: false }),
                          });
                          setStatus(res.ok ? t('status.publicWikiDisabled') : t('status.failedDisablePublicWiki'));
                          await loadVault();
                        }}
                      >
                        {t('settings.disable')}
                      </button>
                    </>
                  )}
                </>
              )}
              {isOwner && Number(vaultMeta.AllowPublicPages) !== 1 && (
                <button
                  type="button"
                  className="text-[var(--accent-soft)] hover:underline"
                  onClick={async () => {
                    const res = await fetch(`/api/vaults/${vaultId}`, {
                      method: 'PATCH',
                      credentials: 'include',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ allowPublicPages: true }),
                    });
                    setStatus(res.ok ? t('status.publicWikiEnabled') : t('status.failedEnablePublicWiki'));
                    await loadVault();
                  }}
                >
                  {t('chrome.enablePublicWiki')}
                </button>
              )}
            </div>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <input
              className="input w-44 py-1.5"
              placeholder={t('chrome.filterNotes')}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              title={t('chrome.filterNotesTitle')}
            />
            <button
              type="button"
              className="btn-ghost py-1.5"
              onClick={() => setQuickOpen(true)}
              title={t('chrome.jumpTitle')}
            >
              {`${t('chrome.jump')}…`}
            </button>
            {canEdit && (
              <button type="button" className="btn-primary py-1.5" onClick={() => setCreateOpen(true)}>
                {t('chrome.newNote')}
              </button>
            )}
            <button
              type="button"
              className={`py-1.5 ${centerMode === 'mindmap' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => void toggleFullMindmap()}
              title={t('chrome.showMindmap')}
            >
              {centerMode === 'mindmap' ? t('chrome.editor') : t('chrome.mindmap')}
            </button>
            <button
              type="button"
              className={`py-1.5 ${centerMode === 'flashcards' ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => toggleFlashcards()}
              title={t('chrome.studyFlashcards')}
            >
              {centerMode === 'flashcards' ? t('chrome.editor') : t('chrome.flashcards')}
            </button>
            {canEdit && (
              <button
                type="button"
                className="btn-ghost py-1.5"
                disabled={zipImporting}
                onClick={() => zipInputRef.current?.click()}
                title={t('chrome.importZipTitle')}
              >
                {zipImporting ? t('common.loading') : t('chrome.importZip')}
              </button>
            )}
            {canEdit && (
              <button type="button" className="btn-ghost py-1.5" onClick={() => openPmTasks()}>
                {t('chrome.myelinTasks')}
              </button>
            )}
            {(status || saveState === 'dirty' || saveState === 'saving' || saveState === 'saved') && (
              <span className="max-w-[220px] truncate rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-[11px] text-[var(--muted)]">
                {saveState === 'saving'
                  ? t('chrome.saving')
                  : saveState === 'dirty'
                    ? t('chrome.unsavedTitle')
                    : status || (saveState === 'saved' ? t('common.save') : '')}
              </span>
            )}
            <AppUserMenu dense showSignInWhenGuest />
          </div>
        </div>

        <input
          ref={zipInputRef}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0] || null;
            e.target.value = '';
            void onZipFileChosen(file);
          }}
        />
      </header>
      <PmSsoBanner />

      <div
        className={`relative grid min-h-0 flex-1 overflow-hidden ${
          isLgUp && !chromeFull ? 'grid-cols-[260px_1fr_300px]' : 'grid-cols-1'
        }`}
      >
        {!isLgUp && !chromeFull && (notesOpen || contextOpen) && (
          <button
            type="button"
            className="fixed inset-0 z-40 bg-black/55 lg:hidden"
            aria-label={t('chrome.closePanel')}
            onClick={() => {
              setNotesOpen(false);
              setContextOpen(false);
            }}
          />
        )}

        <aside
          className={`flex min-h-0 flex-col overflow-hidden border-[var(--border)] bg-[var(--panel)] ${
            isLgUp && !chromeFull
              ? 'border-r bg-[var(--panel)]/40'
              : chromeFull
                ? 'hidden'
                : `fixed inset-y-0 left-0 z-50 w-[min(100%,18rem)] border-r shadow-2xl transition-transform duration-200 ease-out ${
                    notesOpen ? 'translate-x-0' : '-translate-x-full'
                  } pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]`
          }`}
        >
          <div className="min-h-0 flex-1 overflow-auto p-3">
            <div className="mb-2 flex items-center justify-between gap-2 px-2 lg:block">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                {t('chrome.notes')} · {notes.length}
              </p>
              <button
                type="button"
                className="btn-ghost py-1 text-xs lg:hidden"
                onClick={() => setNotesOpen(false)}
              >
                {t('chrome.close')}
              </button>
            </div>
            <input
              className="input mb-3 w-full py-1.5 lg:hidden"
              placeholder={t('chrome.filterNotes')}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <NotesFolderTree
              notes={notes}
              selectedId={selectedId}
              onOpenNote={(id) => void openNote(id)}
            />
          </div>
          <VaultSwitcher
            currentVaultId={vaultId}
            currentVaultName={vaultMeta.Name || `Vault #${vaultId}`}
            onOpenOptions={() => setVaultOptionsOpen(true)}
          />
        </aside>

        <section
          className={`flex min-h-0 flex-col overflow-hidden ${
            boardFull ? 'gap-0 p-0' : 'gap-3 p-3 sm:p-4'
          }`}
        >
          {centerMode === 'mindmap' && graph ? (
            <FullMindmapPane
              graph={graph}
              graphToken={graphToken}
              selectedId={selectedId}
              onOpenNote={(id, node) => {
                if (node.Restricted) return;
                const targetVault = node.VaultId != null ? Number(node.VaultId) : Number(vaultId);
                if (targetVault !== Number(vaultId)) {
                  router.push(`/vaults/${targetVault}?note=${id}`);
                  return;
                }
                void openNote(id);
              }}
            />
          ) : centerMode === 'flashcards' ? (
            <FlashcardsStudy
              cards={vaultFoldCards}
              notes={noteIndex}
              linkableVaults={linkableVaults}
              vaultId={Number(vaultId)}
              loading={flashcardsLoading}
              onClose={() => setCenterMode('editor')}
              onOpenNote={(id, openVaultId) => {
                const current = Number(vaultId);
                if (openVaultId && openVaultId !== current) {
                  router.push(`/vaults/${openVaultId}?note=${id}`);
                  return;
                }
                void openNote(id);
              }}
              onPeekNote={(next) => setPeekTarget(next)}
              onCreateNoteFromWikilink={
                canEdit
                  ? (wikilinkTitle) =>
                      void createNote(wikilinkTitle, { linkFromNoteId: selectedId })
                  : undefined
              }
              onCreateCrossVaultNote={
                canEdit
                  ? (targetVaultId, wikilinkTitle) =>
                      void createNote(wikilinkTitle, {
                        targetVaultId,
                        linkFromNoteId: selectedId,
                      })
                  : undefined
              }
              onShareCard={
                canEdit
                  ? (card) => {
                      if (!card.sourceNoteId) return;
                      const source = notes.find((n) => n.Id === card.sourceNoteId);
                      setFlashShare({
                        noteId: card.sourceNoteId,
                        foldFront: card.front,
                        title: card.sourceTitle || card.front,
                        visibility: source?.Visibility ?? null,
                      });
                    }
                  : undefined
              }
              emptyHint={t('chrome.emptyFoldCardsVault')}
            />
          ) : selectedId ? (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
              {/* Mobile note chrome: title first, then compact actions */}
              {!boardFull && (
              <div className="shrink-0 space-y-2 lg:hidden">
                <div className="flex items-center gap-2">
                  <NoteIconPicker value={noteIcon} onChange={setNoteIcon} disabled={!canEdit} />
                  <input
                    className="input min-w-0 flex-1 py-2 text-base font-semibold tracking-tight"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    aria-label={t('chrome.noteTitle')}
                    placeholder={t('chrome.titlePlaceholder')}
                    title={t('chrome.titleHint')}
                    disabled={!canEdit || isHubNote}
                  />
                </div>
                {title.includes('/') && (
                  <p className="truncate pl-12 text-[11px] text-[var(--muted)]">
                    → {noteLeafName(title)} {t('chrome.inFolder')}
                  </p>
                )}
                <div className="flex items-center gap-1.5">
                  <select
                    className="input min-w-0 flex-1 py-1.5 text-xs"
                    value={visibility}
                    onChange={(e) => setVisibility(e.target.value)}
                    aria-label={t('chrome.visibility')}
                    disabled={!canEdit || isHubNote}
                  >
                    <option value="">
                      {t('chrome.visibilityDefault', {
                        value: (vaultMeta.DefaultVisibility || 'private').toLowerCase(),
                      })}
                    </option>
                    <option value="private">{t('chrome.visPrivate')}</option>
                    <option value="authenticated">{t('chrome.visAuthenticated')}</option>
                    <option value="unlisted">{t('chrome.visUnlisted')}</option>
                    <option value="public">{t('chrome.visPublic')}</option>
                  </select>
                  {canEdit && (
                    <button
                      type="button"
                      className="btn-primary shrink-0 px-3 py-1.5 text-sm"
                      disabled={saveState === 'saving'}
                      onClick={() => void saveNote({ reason: 'manual' })}
                      title={t('chrome.saveTitle')}
                    >
                      {saveState === 'saving'
                        ? '…'
                        : dirty
                          ? `${t('common.save')}*`
                          : t('common.save')}
                    </button>
                  )}
                  {isCanvas && (
                    <button
                      type="button"
                      className="btn-ghost shrink-0 px-2.5 py-1.5 text-sm"
                      onClick={() => toggleBoardMaximize()}
                      title={isFlow ? t('chrome.maximizeFlow') : t('chrome.maximizeWhiteboard')}
                      aria-label={isFlow ? t('chrome.maximizeFlow') : t('chrome.maximizeWhiteboard')}
                    >
                      Max
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-ghost shrink-0 px-2.5 py-1.5 text-sm"
                    onClick={() => setExportOpen(true)}
                  title={t('chrome.exportNote')}
                  aria-label={t('chrome.export')}
                    hidden={isCanvas}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                      <path
                        d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                  {canEdit && !isHubNote && (
                    <button
                      type="button"
                      className="btn-ghost shrink-0 px-2.5 py-1.5 text-sm"
                      onClick={() => setShareOpen(true)}
                      title={t('chrome.shareTitle')}
                      aria-label={t('chrome.share')}
                    >
                      {t('chrome.share')}
                    </button>
                  )}
                  {canEdit && isPersonalWork && selectedId && !isHubNote && !isCanvas && (
                    <button
                      type="button"
                      className="btn-ghost shrink-0 px-2.5 py-1.5 text-sm"
                      disabled={hubLinkBusy}
                      onClick={() => void linkSelectedToHub()}
                      title={t('chrome.linkMyWork')}
                      aria-label={t('chrome.linkMyWork')}
                    >
                      {hubLinkBusy ? t('chrome.linking') : t('chrome.linkMyWork')}
                    </button>
                  )}
                  {canEdit && !isHubNote && (
                    <button
                      type="button"
                      className="btn-danger shrink-0 px-2.5 py-1.5 text-sm"
                      onClick={() => setDeleteOpen(true)}
                      title={t('chrome.deleteTitle')}
                      aria-label={t('chrome.delete')}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
                        <path
                          d="M4 7h16M9 7V5h6v2m-8 0v12a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V7"
                          stroke="currentColor"
                          strokeWidth="1.75"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
              )}

              {/* Desktop note chrome */}
              {!boardFull && (
              <div className="hidden shrink-0 flex-wrap items-center gap-2 lg:flex">
                <NoteIconPicker value={noteIcon} onChange={setNoteIcon} disabled={!canEdit} />
                <input
                  className="input min-w-0 flex-1 py-2 text-base font-semibold tracking-tight"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  aria-label={t('chrome.noteTitle')}
                  placeholder={t('chrome.titlePlaceholder')}
                  title={t('chrome.titleHint')}
                  disabled={!canEdit}
                />
                {title.includes('/') && (
                  <span className="text-[11px] text-[var(--muted)]">
                    → {noteLeafName(title)} {t('chrome.inFolder')}
                  </span>
                )}
                <select
                  className="input max-w-full"
                  value={visibility}
                  onChange={(e) => setVisibility(e.target.value)}
                  aria-label={t('chrome.visibility')}
                  disabled={!canEdit}
                >
                  <option value="">
                    Vault default ({(vaultMeta.DefaultVisibility || 'private').toLowerCase()})
                  </option>
                  <option value="private">{t('chrome.visPrivate')}</option>
                  <option value="authenticated">{t('chrome.visAuthenticated')}</option>
                  <option value="unlisted">{t('chrome.visUnlisted')}</option>
                  <option value="public">{t('chrome.visPublic')}</option>
                </select>
                {canEdit && (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={saveState === 'saving'}
                    onClick={() => void saveNote({ reason: 'manual' })}
                    title={t('chrome.saveTitle')}
                  >
                    {saveState === 'saving'
                      ? t('chrome.saving')
                      : dirty
                        ? `${t('common.save')}*`
                        : t('common.save')}
                  </button>
                )}
                {isCanvas && (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => toggleBoardMaximize()}
                    title={isFlow ? t('chrome.maximizeFlow') : t('chrome.maximizeWhiteboard')}
                  >
                    {isFlow ? t('chrome.maximizeFlow') : t('chrome.maximizeWhiteboard')}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setExportOpen(true)}
                  title={t('chrome.exportNote')}
                  hidden={isCanvas}
                >
                  {t('chrome.export')}
                </button>
                {canEdit && !isHubNote && (
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => setShareOpen(true)}
                    title={t('chrome.shareTitle')}
                  >
                    {`${t('chrome.share')}…`}
                  </button>
                )}
                {canEdit && isPersonalWork && selectedId && !isHubNote && !isCanvas && (
                  <button
                    type="button"
                    className="btn-ghost"
                    disabled={hubLinkBusy}
                    onClick={() => void linkSelectedToHub()}
                    title={t('chrome.linkMyWorkTitle')}
                  >
                    {hubLinkBusy ? t('chrome.linking') : t('chrome.linkMyWork')}
                  </button>
                )}
                {canEdit && !isHubNote && (
                  <button
                    type="button"
                    className="btn-danger"
                    onClick={() => setDeleteOpen(true)}
                    title={t('chrome.deleteTitle')}
                  >
                    {t('chrome.delete')}
                  </button>
                )}
              </div>
              )}
              {isHubNote && !boardFull && (
                <p className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface-2)]/50 px-3 py-2 text-xs text-[var(--muted)]">
                  {t('chrome.hubPullOnlyBanner')}
                </p>
              )}
              {!boardFull && (
                <NotePresenceBanner
                  peers={presencePeers}
                  softLock={softLock}
                  nowMs={presenceNowMs}
                />
              )}
              {isWhiteboard ? (
                <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                {boardFull && (
                  <div className="pointer-events-none absolute right-3 top-3 z-20 flex gap-2">
                    <button
                      type="button"
                      className="pointer-events-auto btn-ghost bg-[var(--panel)]/90 text-xs shadow-lg backdrop-blur"
                      onClick={() => toggleBoardMaximize()}
                      title={t('chrome.exitMaximize')}
                    >
                      {t('chrome.exitMaximize')}
                    </button>
                  </div>
                )}
                <WhiteboardEditor
                  ref={whiteboardRef}
                  noteId={selectedId}
                  vaultId={vaultId}
                  boardPath={notes.find((n) => n.Id === selectedId)?.Path || `${title}.md`}
                  boardJson={boardJson}
                  canEdit={canEdit}
                  notes={noteIndex}
                  onBoardChange={onBoardChange}
                  onOpenNote={(id) => void openNote(id)}
                  onPeekNote={(id, peekTitle) =>
                    setPeekTarget({
                      noteId: id,
                      vaultId: Number(vaultId),
                      titleHint: peekTitle,
                    })
                  }
                  onCreateNoteFromText={(prefill, elementId) => {
                    setCreateFromTextTitle(prefill);
                    setCreateFromTextElementId(elementId);
                    setCreateFromTextOpen(true);
                  }}
                />
                </div>
              ) : isFlow ? (
                <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                {boardFull && (
                  <div className="pointer-events-none absolute right-3 top-3 z-20 flex gap-2">
                    <button
                      type="button"
                      className="pointer-events-auto btn-ghost bg-[var(--panel)]/90 text-xs shadow-lg backdrop-blur"
                      onClick={() => toggleBoardMaximize()}
                      title={t('chrome.exitMaximize')}
                    >
                      {t('chrome.exitMaximize')}
                    </button>
                  </div>
                )}
                <FlowEditor
                  noteId={selectedId!}
                  vaultId={vaultId}
                  boardPath={notes.find((n) => n.Id === selectedId)?.Path || `${title}.md`}
                  boardJson={boardJson}
                  canEdit={canEdit}
                  onBoardChange={onBoardChange}
                />
                </div>
              ) : (
                <MarkdownNoteEditor
                  value={body}
                  onChange={setBody}
                  onServerBody={applyServerBody}
                  vaultId={vaultId}
                  noteId={selectedId}
                  noteTitle={title}
                  notePath={notes.find((n) => n.Id === selectedId)?.Path || `${title}.md`}
                  notes={noteIndex}
                  linkableVaults={linkableVaults}
                  plannerLinks={plannerLinks}
                  onPlannerLinksChange={setPlannerLinks}
                  onOpenNote={(id) => void openNote(id)}
                  onOpenCrossVaultNote={(targetVaultId, noteId) => {
                    router.push(`/vaults/${targetVaultId}?note=${noteId}`);
                  }}
                  onCreateNoteFromWikilink={
                    canEdit
                      ? (wikilinkTitle) =>
                          void createNote(wikilinkTitle, { linkFromNoteId: selectedId })
                      : undefined
                  }
                  onCreateCrossVaultNote={
                    canEdit
                      ? (targetVaultId, wikilinkTitle) =>
                          void createNote(wikilinkTitle, {
                            targetVaultId,
                            linkFromNoteId: selectedId,
                          })
                      : undefined
                  }
                  onCreateWhiteboardEmbed={
                    canEdit
                      ? (embedTitle, embedVaultId) => {
                          void (async () => {
                            const saved = await ensureNoteSaved();
                            if (!saved) return;
                            const newId = await createNote(embedTitle, {
                              kind: 'whiteboard',
                              linkFromNoteId: selectedId,
                              skipOpen: true,
                              ...(embedVaultId && embedVaultId !== Number(vaultId)
                                ? { targetVaultId: embedVaultId }
                                : {}),
                            });
                            if (!newId) return;
                            if (embedVaultId && embedVaultId !== Number(vaultId)) {
                              router.push(`/vaults/${embedVaultId}?note=${newId}`);
                              return;
                            }
                            await openNote(newId);
                          })();
                        }
                      : undefined
                  }
                  onEditBoardEmbed={
                    canEdit
                      ? (embedNoteId, embedVaultId) => {
                          void (async () => {
                            if (embedVaultId && embedVaultId !== Number(vaultId)) {
                              const saved = await ensureNoteSaved();
                              if (!saved) return;
                              router.push(`/vaults/${embedVaultId}?note=${embedNoteId}`);
                              return;
                            }
                            const saved = await ensureNoteSaved();
                            if (!saved) return;
                            await openNote(embedNoteId);
                          })();
                        }
                      : undefined
                  }
                  onStatus={setStatus}
                  readOnly={!canEdit}
                  compact={!isLgUp}
                  insertRequest={editorInsertRequest}
                  onMediaUploaded={() => setAttachmentsRefresh((n) => n + 1)}
                  attachmentsRefreshToken={attachmentsRefresh}
                />
              )}
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] bg-[var(--panel)]/30 px-6 text-center sm:px-8">
              <p className="text-lg font-semibold tracking-tight">{t('chrome.selectNote')}</p>
              <p className="mt-2 max-w-md text-sm text-[var(--muted)]">
                {t('chrome.selectNoteHintBefore')}{' '}
                <code className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[var(--accent-soft)]">
                  [[Note title]]
                </code>{' '}
                {t('chrome.selectNoteHintAfter')}
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  className="btn-ghost lg:hidden"
                  onClick={() => setNotesOpen(true)}
                >
                  {t('chrome.browseNotes')}
                </button>
                {canEdit && (
                  <button type="button" className="btn-primary" onClick={() => setCreateOpen(true)}>
                    {t('chrome.newNote')}
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        <aside
          className={`flex min-h-0 flex-col overflow-hidden border-[var(--border)] bg-[var(--panel)] ${
            isLgUp && !chromeFull
              ? 'border-l bg-[var(--panel)]/40'
              : chromeFull
                ? 'hidden'
                : `fixed inset-y-0 right-0 z-50 w-[min(100%,20rem)] border-l shadow-2xl transition-transform duration-200 ease-out ${
                    contextOpen ? 'translate-x-0' : 'translate-x-full'
                  } pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]`
          }`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2 lg:hidden">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
              {t('chrome.info')}
            </p>
            <button type="button" className="btn-ghost py-1 text-xs" onClick={() => setContextOpen(false)}>
              {t('chrome.close')}
            </button>
          </div>
          <div className="shrink-0 border-b border-[var(--border)] p-3">
            <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
              {t('chrome.focusedMindmap')}
            </h2>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">{t('status.currentNoteDirectLinks')}</p>
            <div className="mt-2">
              {graph ? (
                <NoteGraphMindmap
                  nodes={graph.nodes}
                  edges={graph.edges}
                  height={220}
                  focusId={selectedId}
                  variant="focus"
                  reloadToken={`${graphToken}-${selectedId ?? 'none'}`}
                  compactLegend
                  onNodeClick={(id, node) => {
                    if (node.Restricted) return;
                    const targetVault = node.VaultId != null ? Number(node.VaultId) : Number(vaultId);
                    if (targetVault !== Number(vaultId)) {
                      router.push(`/vaults/${targetVault}?note=${id}`);
                      return;
                    }
                    void openNote(id);
                  }}
                />
              ) : (
                <div className="flex h-[220px] items-center justify-center rounded-xl border border-dashed border-[var(--border)] text-xs text-[var(--muted)]">
                  {t('chrome.loadingMindmap')}
                </div>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto p-4 text-sm">
            {selectedId && (
              <div className="mb-6">
                {!isCanvas && (
                <NoteTasksPanel
                  vaultId={vaultId}
                  noteId={selectedId}
                  noteTitle={title}
                  body={body}
                  hasProject={!!vaultMeta.PmProjectId}
                  onBodyChange={applyServerBody}
                  onCommitBody={commitLocalBody}
                  onEnsureSaved={ensureNoteSaved}
                  onStatus={setStatus}
                  onPlannerLinksChange={setPlannerLinks}
                  compact
                  readOnly={!canEdit}
                  notes={noteIndex}
                  linkableVaults={linkableVaults}
                  onOpenNote={(id) => void openNote(id)}
                  onOpenCrossVaultNote={(targetVaultId, noteId) => {
                    router.push(`/vaults/${targetVaultId}?note=${noteId}`);
                  }}
                  onPeekNote={(next) => setPeekTarget(next)}
                  pullOnly={isHubNote}
                  onRefreshPlanner={
                    isHubNote && canEdit ? () => refreshHubTasks() : undefined
                  }
                  refreshingPlanner={hubRefreshing}
                  onOpenPmSettings={isPersonalWork ? undefined : () => setPmTasksOpen(true)}
                />
                )}
                <div className={isCanvas ? '' : 'mt-4'}>
                  <NoteAttachmentsPanel
                    vaultId={vaultId}
                    noteId={selectedId}
                    readOnly={!canEdit}
                    refreshToken={attachmentsRefresh}
                    onStatus={setStatus}
                    onUploaded={() => setAttachmentsRefresh((n) => n + 1)}
                    onInsertMarkdown={
                      isCanvas
                        ? undefined
                        : (snippet) => {
                            setEditorInsertRequest({ id: Date.now(), snippet });
                          }
                    }
                  />
                </div>
              </div>
            )}

            <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
              {t('chrome.references')}
            </h2>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">
              {isCanvas ? t('chrome.referencesFromBoard') : t('chrome.referencesFromNote')}
            </p>
            <div className="mt-2 space-y-1">
              {references.length === 0 && <p className="text-[var(--muted)]">{t('chrome.noneYet')}</p>}
              {references.map((b) => (
                <button
                  key={`ref-${b.Id}-${b.Kind}-${b.VaultId || vaultId}`}
                  type="button"
                  className="block w-full rounded-lg px-2 py-1.5 text-left text-[var(--accent-soft)] transition hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={Boolean(b.Restricted)}
                  title={b.Restricted ? t('chrome.noAccessThisNote') : undefined}
                  onClick={() => {
                    if (b.Restricted) return;
                    const targetVault = b.VaultId != null ? Number(b.VaultId) : Number(vaultId);
                    if (targetVault !== Number(vaultId)) {
                      router.push(`/vaults/${targetVault}?note=${b.Id}`);
                      return;
                    }
                    void openNote(b.Id);
                  }}
                >
                  → {b.Title}
                  {b.Restricted ? (
                    <span className="ml-1 rounded border border-[var(--border)] px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                      {t('chrome.noAccess')}
                    </span>
                  ) : null}
                  {b.VaultName && Number(b.VaultId) !== Number(vaultId) ? (
                    <span className="text-[11px] text-[var(--muted)]"> · {b.VaultName}</span>
                  ) : null}{' '}
                  <span className="text-[11px] text-[var(--muted)]">
                    ({b.Kind === 'boardlink' ? t('chrome.linkKindBoard') : b.Kind})
                  </span>
                </button>
              ))}
            </div>

            <h2 className="mt-6 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
              {t('chrome.backlinks')}
            </h2>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">{t('chrome.backlinksHint')}</p>
            <div className="mt-2 space-y-1">
              {backlinks.length === 0 && <p className="text-[var(--muted)]">{t('chrome.noneYet')}</p>}
              {backlinks.map((b) => (
                <button
                  key={`bl-${b.Id}-${b.Kind}-${b.VaultId || vaultId}`}
                  type="button"
                  className="block w-full rounded-lg px-2 py-1.5 text-left text-[var(--accent-soft)] transition hover:bg-[var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={Boolean(b.Restricted)}
                  title={b.Restricted ? t('chrome.noAccessThisNote') : undefined}
                  onClick={() => {
                    if (b.Restricted) return;
                    const targetVault = b.VaultId != null ? Number(b.VaultId) : Number(vaultId);
                    if (targetVault !== Number(vaultId)) {
                      router.push(`/vaults/${targetVault}?note=${b.Id}`);
                      return;
                    }
                    void openNote(b.Id);
                  }}
                >
                  → {b.Title}
                  {b.Restricted ? (
                    <span className="ml-1 rounded border border-[var(--border)] px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                      {t('chrome.noAccess')}
                    </span>
                  ) : null}
                  {b.VaultName && Number(b.VaultId) !== Number(vaultId) ? (
                    <span className="text-[11px] text-[var(--muted)]"> · {b.VaultName}</span>
                  ) : null}{' '}
                  <span className="text-[11px] text-[var(--muted)]">
                    ({b.Kind === 'boardlink' ? t('chrome.linkKindBoard') : b.Kind})
                  </span>
                </button>
              ))}
            </div>

            {revisions.length > 0 && (
              <>
                <h2 className="mb-2 mt-6 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  {t('chrome.history')}
                </h2>
                {visibleRevisions.map((r) => (
                  <div key={r.RevisionNumber} className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--muted)]">
                      #{r.RevisionNumber} ·{' '}
                      {r.Source === 'auto'
                        ? t('chrome.revisionAutosave')
                        : r.Source === 'refresh'
                          ? t('chrome.revisionRefresh')
                          : t('chrome.revisionManual')}{' '}
                      · {new Date(r.CreatedAt).toLocaleString()}
                    </span>
                    <button
                      type="button"
                      className="text-[11px] font-medium text-[var(--accent-soft)]"
                      onClick={() => void openRevisionDiff(r.RevisionNumber)}
                    >
                      {t('chrome.compare')}
                    </button>
                  </div>
                ))}
                {revisions.length > HISTORY_PREVIEW && (
                  <button
                    type="button"
                    className="mt-1 text-[11px] font-medium text-[var(--accent-soft)]"
                    onClick={() => setHistoryExpanded((v) => !v)}
                  >
                    {historyExpanded
                      ? t('chrome.showLess')
                      : t('chrome.showOlder', {
                          count: revisions.length - HISTORY_PREVIEW,
                        })}
                  </button>
                )}
              </>
            )}

            {selectedId && (
              <div className="mt-6 border-t border-[var(--border)] pt-4">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--muted)]">
                  {t('chrome.publicPage')}
                </h2>
                {notePublicUrl ? (
                  <Link
                    href={notePublicUrl}
                    className="mt-2 inline-block text-xs text-[var(--accent-soft)]"
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('chrome.openNoteOnWiki')}
                  </Link>
                ) : (
                  <p className="mt-2 text-[11px] leading-relaxed text-[var(--muted)]">
                    {Number(vaultMeta.AllowPublicPages) !== 1
                      ? t('chrome.enablePublicWikiFirst')
                      : t('chrome.wikiAudienceNoteHint')}
                  </p>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      <CreateNoteModal
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onConfirm={(v, opts) => void createNote(v, { template: opts.template, kind: opts.kind })}
      />

      <CreateNoteModal
        open={createFromTextOpen}
        initialTitle={createFromTextTitle}
        initialKind="note"
        lockKind
        onCancel={() => {
          setCreateFromTextOpen(false);
          setCreateFromTextElementId(null);
        }}
        onConfirm={(v, opts) => {
          void (async () => {
            const elementId = createFromTextElementId;
            try {
              const newId = await createNote(v, {
                template: opts.template,
                kind: 'note',
                skipOpen: true,
              });
              if (newId && elementId) {
                whiteboardRef.current?.linkElementToNote(elementId, newId, v.trim());
                setStatus(t('status.createdAndLinked', { title: v.trim() }));
              }
            } catch {
              // status already set in createNote
            } finally {
              setCreateFromTextElementId(null);
            }
          })();
        }}
      />

      <QuickSwitcher
        open={quickOpen}
        vaultId={vaultId}
        notes={noteIndex}
        onClose={() => setQuickOpen(false)}
        onOpenNote={(id) => void openNote(id)}
      />

      <ConfirmModal
        open={softLockConfirmOpen}
        title={t('chrome.presenceSoftLockTitle')}
        message={t('chrome.presenceSoftLockMessage', {
          name: softLock?.username || '…',
        })}
        confirmLabel={t('chrome.presenceSaveAnyway')}
        cancelLabel={t('common.cancel')}
        danger
        onConfirm={() => {
          setSoftLockConfirmOpen(false);
          void saveNote({ reason: 'manual', ignoreSoftLock: true });
        }}
        onCancel={() => setSoftLockConfirmOpen(false)}
      />

      <ConfirmModal
        open={pendingSwitchId != null}
        title={t('chrome.unsavedTitle')}
        message={t('chrome.unsavedMessage')}
        confirmLabel={t('chrome.discardOpen')}
        cancelLabel={t('chrome.stay')}
        danger
        onConfirm={() => {
          const id = pendingSwitchId;
          setPendingSwitchId(null);
          if (id != null) void openNote(id, { force: true });
        }}
        onCancel={() => setPendingSwitchId(null)}
      />

      <ConfirmModal
        open={deleteOpen}
        title={t('chrome.trashTitle')}
        message={t('chrome.trashMessage')}
        confirmLabel={deleting ? t('common.loading') : t('chrome.trashTitle')}
        danger
        onConfirm={() => {
          if (!deleting) void deleteNote();
        }}
        onCancel={() => {
          if (!deleting) setDeleteOpen(false);
        }}
      />

      <ConfirmModal
        open={zipOverwriteOpen}
        title={t('chrome.importZipModalTitle')}
        message={t('chrome.importZipMessage')}
        confirmLabel={t('chrome.importSkipExisting')}
        altConfirmLabel={t('chrome.importOverwrite')}
        onConfirm={() => {
          setZipOverwriteOpen(false);
          if (pendingZipBase64) void runZipImport(pendingZipBase64, false);
        }}
        onAltConfirm={() => {
          setZipOverwriteOpen(false);
          if (pendingZipBase64) void runZipImport(pendingZipBase64, true);
        }}
        onCancel={() => {
          setZipOverwriteOpen(false);
          setPendingZipBase64(null);
        }}
      />

      <RevisionDiffModal
        open={diffOpen}
        loading={diffLoading}
        revision={diffRevision}
        current={{
          title,
          path: notes.find((n) => n.Id === selectedId)?.Path || `${title}.md`,
          bodyMarkdown: body,
          visibility,
        }}
        restoring={diffRestoring}
        applying={diffApplying}
        onClose={() => {
          if (diffRestoring || diffApplying) return;
          setDiffOpen(false);
          setDiffRevision(null);
          setDiffRevNumber(null);
        }}
        onRestore={() => {
          if (diffRevNumber != null) void restore(diffRevNumber);
        }}
        onApplyPartial={(patch) => {
          void applyPartialRestore(patch);
        }}
      />

      <NoteConflictModal
        open={Boolean(conflictServer && conflictDraft)}
        server={conflictServer}
        draft={conflictDraft}
        saving={conflictSaving}
        onClose={() => {
          if (conflictSaving) return;
          setConflictServer(null);
          setConflictDraft(null);
        }}
        onDraftChange={setConflictDraft}
        onTakeServer={resolveConflictTakeServer}
        onKeepMine={() => {
          void resolveConflictKeepMine();
        }}
        onSaveMerged={() => {
          void resolveConflictSaveMerged();
        }}
      />

      <VaultOptionsModal
        open={vaultOptionsOpen}
        vaultId={vaultId}
        vaultName={vaultMeta.Name || `Vault #${vaultId}`}
        vaultSlug={vaultMeta.slug || ''}
        isOwner={isOwner}
        canEdit={canEdit}
        defaultVisibility={vaultMeta.DefaultVisibility || 'private'}
        pmProjectId={vaultMeta.PmProjectId}
        pmProjectName={vaultMeta.PmProjectName}
        pmProjectOpenUrl={vaultMeta.PmProjectOpenUrl}
        pmOrganizationId={vaultMeta.PmOrganizationId}
        pmAutoAssignOnCreate={Number(vaultMeta.PmAutoAssignOnCreate) === 1}
        pmDefaultSprintId={
          vaultMeta.PmDefaultSprintId != null && Number(vaultMeta.PmDefaultSprintId) > 0
            ? Number(vaultMeta.PmDefaultSprintId)
            : null
        }
        initialTab={vaultOptionsTab || 'links'}
        notes={noteIndex}
        onClose={() => {
          setVaultOptionsOpen(false);
          setVaultOptionsTab(undefined);
        }}
        onChanged={() => {
          void loadVault();
          void loadNotes();
          void loadGraph();
        }}
        onNotesMutated={(noteIds) => {
          if (selectedId != null && noteIds.includes(selectedId) && !dirty) {
            void openNote(selectedId, { force: true });
          }
        }}
        onStatus={setStatus}
        onOpenNote={(id) => {
          setVaultOptionsOpen(false);
          setVaultOptionsTab(undefined);
          void openNote(id);
        }}
        isPersonalWork={isPersonalWork}
        onCreateMissingNote={async (wikilinkTitle, linkFromNoteId) => {
          await createNote(wikilinkTitle, { linkFromNoteId, skipOpen: true });
        }}
      />

      <VaultPmSettingsModal
        open={pmTasksOpen}
        vaultId={vaultId}
        vaultName={vaultMeta.Name || `Vault #${vaultId}`}
        pmProjectId={vaultMeta.PmProjectId}
        pmProjectName={vaultMeta.PmProjectName}
        pmProjectOpenUrl={vaultMeta.PmProjectOpenUrl}
        pmOrganizationId={vaultMeta.PmOrganizationId}
        pmAutoAssignOnCreate={Number(vaultMeta.PmAutoAssignOnCreate) === 1}
        pmDefaultSprintId={
          vaultMeta.PmDefaultSprintId != null && Number(vaultMeta.PmDefaultSprintId) > 0
            ? Number(vaultMeta.PmDefaultSprintId)
            : null
        }
        isOwner={isOwner}
        onClose={() => setPmTasksOpen(false)}
        onChanged={() => {
          void loadVault();
          void loadNotes();
        }}
        onNotesMutated={(noteIds) => {
          if (selectedId != null && noteIds.includes(selectedId) && !dirty) {
            void openNote(selectedId, { force: true });
          }
        }}
        onStatus={setStatus}
        onOpenNote={(id) => {
          setPmTasksOpen(false);
          void openNote(id);
        }}
        notes={noteIndex}
      />

      <NoteExportModal
        open={exportOpen}
        vaultId={vaultId}
        noteId={selectedId}
        noteTitle={title}
        bodyMarkdown={body}
        notes={noteIndex}
        linkableVaults={linkableVaults}
        onBeforeExport={ensureNoteSaved}
        onClose={() => setExportOpen(false)}
      />

      <NoteShareModal
        open={shareOpen}
        vaultId={vaultId}
        noteId={selectedId}
        noteTitle={title}
        noteVisibility={visibility || vaultMeta.DefaultVisibility || null}
        onClose={() => setShareOpen(false)}
        onStatus={setStatus}
        onTransferDone={(result) => {
          setShareOpen(false);
          setStatus(
            result.mode === 'move'
              ? t('status.noteMovedDestination')
              : t('status.noteCopiedDestination')
          );
          if (result.mode === 'move') {
            setSelectedId(null);
            setBody('');
            setTitle('');
            void loadNotes();
            void loadGraph();
          }
          router.push(`/vaults/${result.vaultId}?note=${result.noteId}`);
        }}
      />

      <NoteShareModal
        open={Boolean(flashShare)}
        vaultId={vaultId}
        noteId={flashShare?.noteId ?? null}
        noteTitle={flashShare?.title || ''}
        foldFront={flashShare?.foldFront || null}
        noteVisibility={flashShare?.visibility ?? null}
        onClose={() => setFlashShare(null)}
        onStatus={setStatus}
      />

      <NotePeekModal
        open={Boolean(peekTarget)}
        target={peekTarget}
        notes={noteIndex}
        linkableVaults={linkableVaults}
        onClose={() => setPeekTarget(null)}
        onOpenNote={(id, openVaultId) => {
          const current = Number(vaultId);
          if (openVaultId && openVaultId !== current) {
            router.push(`/vaults/${openVaultId}?note=${id}`);
          } else {
            void openNote(id);
          }
        }}
        onPeekNote={(next) => setPeekTarget(next)}
        onCreateNoteFromWikilink={
          canEdit
            ? (wikilinkTitle) => void createNote(wikilinkTitle, { linkFromNoteId: selectedId })
            : undefined
        }
        onCreateCrossVaultNote={
          canEdit
            ? (targetVaultId, wikilinkTitle) =>
                void createNote(wikilinkTitle, {
                  targetVaultId,
                  linkFromNoteId: selectedId,
                })
            : undefined
        }
      />
    </div>
  );
}
