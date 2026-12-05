'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import VaultPmSettingsModal from '@/components/VaultPmSettingsModal';
import VaultShareModal from '@/components/VaultShareModal';
import VaultAgentDocsPanel from '@/components/VaultAgentDocsPanel';
import ConfirmModal from '@/components/ConfirmModal';
import StaticWikiExportModal from '@/components/StaticWikiExportModal';
import type { NoteResolveEntry } from '@/lib/notePaths';
import { useI18n } from '@/lib/i18n/provider';

type OptionsTab = 'links' | 'share' | 'pm' | 'vault' | 'trash' | 'agent';

interface BrokenLinkItem {
  noteId: number;
  noteTitle: string;
  notePath: string;
  target: string;
  occurrence: number;
}

interface TrashNote {
  Id: number;
  Title: string;
  Path: string;
  DeletedAt?: string;
}

interface VaultOptionsModalProps {
  open: boolean;
  vaultId: string;
  vaultName: string;
  vaultSlug?: string;
  isOwner: boolean;
  canEdit: boolean;
  defaultVisibility?: string;
  pmProjectId?: number | null;
  pmProjectName?: string | null;
  pmProjectOpenUrl?: string | null;
  pmOrganizationId?: number | null;
  pmAutoAssignOnCreate?: boolean;
  pmDefaultSprintId?: number | null;
  initialTab?: OptionsTab;
  notes?: NoteResolveEntry[];
  onClose: () => void;
  onChanged: () => void;
  onNotesMutated?: (noteIds: number[]) => void;
  onStatus?: (msg: string) => void;
  onOpenNote: (noteId: number) => void;
  isPersonalWork?: boolean;
  onCreateMissingNote: (title: string, linkFromNoteId: number) => Promise<void> | void;
}

export default function VaultOptionsModal({
  open,
  vaultId,
  vaultName,
  vaultSlug = '',
  isOwner,
  canEdit,
  defaultVisibility = 'private',
  pmProjectId,
  pmProjectName,
  pmProjectOpenUrl,
  pmOrganizationId,
  pmAutoAssignOnCreate = false,
  pmDefaultSprintId = null,
  initialTab = 'links',
  notes = [],
  onClose,
  onChanged,
  onNotesMutated,
  onStatus,
  onOpenNote,
  onCreateMissingNote,
  isPersonalWork = false,
}: VaultOptionsModalProps) {
  const { t } = useI18n();
  const router = useRouter();
  const [tab, setTab] = useState<OptionsTab>(initialTab);
  const [broken, setBroken] = useState<BrokenLinkItem[]>([]);
  const [uniqueTargets, setUniqueTargets] = useState(0);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [linksError, setLinksError] = useState('');
  const [busyTarget, setBusyTarget] = useState<string | null>(null);
  const [linksStatus, setLinksStatus] = useState('');
  const [vaultStatus, setVaultStatus] = useState('');
  const [exporting, setExporting] = useState(false);
  const [staticWikiExportOpen, setStaticWikiExportOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deletingVault, setDeletingVault] = useState(false);
  const [trash, setTrash] = useState<TrashNote[]>([]);
  const [loadingTrash, setLoadingTrash] = useState(false);
  const [trashBusy, setTrashBusy] = useState<number | null>(null);
  const [vaultDefaultVis, setVaultDefaultVis] = useState(defaultVisibility || 'private');
  const [nameDraft, setNameDraft] = useState(vaultName);
  const [slugDraft, setSlugDraft] = useState(vaultSlug);
  const [savingVaultSettings, setSavingVaultSettings] = useState(false);
  const [indexBusy, setIndexBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const nextTab =
      initialTab === 'pm' ||
      initialTab === 'vault' ||
      initialTab === 'trash' ||
      initialTab === 'links' ||
      initialTab === 'share' ||
      initialTab === 'agent'
        ? initialTab
        : 'links';
    const allowed =
      nextTab === 'links' ||
      nextTab === 'vault' ||
      nextTab === 'share' ||
      (canEdit && (nextTab === 'trash' || nextTab === 'pm' || nextTab === 'agent'));
    setTab(allowed ? nextTab : 'links');
    setVaultStatus('');
    setStaticWikiExportOpen(false);
    setDeleteConfirm('');
    setVaultDefaultVis((defaultVisibility || 'private').toLowerCase());
    setNameDraft(vaultName);
    setSlugDraft(vaultSlug);
  }, [open, initialTab, defaultVisibility, vaultName, vaultSlug, canEdit]);

  const loadBroken = async () => {
    setLoadingLinks(true);
    setLinksError('');
    try {
      const res = await fetch(`/api/vaults/${vaultId}/broken-links`, { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) {
        setLinksError(data.message || t('chrome.failedScanLinks'));
        setBroken([]);
        return;
      }
      setBroken(data.data?.items || []);
      setUniqueTargets(Number(data.data?.uniqueTargets || 0));
    } catch {
      setLinksError(t('chrome.networkScanLinks'));
    } finally {
      setLoadingLinks(false);
    }
  };

  const loadTrash = async () => {
    setLoadingTrash(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes?trash=1`, { credentials: 'include' });
      const data = await res.json();
      if (res.ok) setTrash(data.data || []);
      else setTrash([]);
    } finally {
      setLoadingTrash(false);
    }
  };

  useEffect(() => {
    if (!open || tab !== 'links') return;
    void loadBroken();
     
  }, [open, tab, vaultId]);

  useEffect(() => {
    if (!open || tab !== 'trash') return;
    void loadTrash();
     
  }, [open, tab, vaultId]);

  const grouped = useMemo(() => {
    const map = new Map<number, { noteId: number; noteTitle: string; notePath: string; links: BrokenLinkItem[] }>();
    for (const item of broken) {
      const g = map.get(item.noteId) || {
        noteId: item.noteId,
        noteTitle: item.noteTitle,
        notePath: item.notePath,
        links: [],
      };
      g.links.push(item);
      map.set(item.noteId, g);
    }
    return [...map.values()];
  }, [broken]);

  if (!open) return null;

  const tabs: Array<{ id: OptionsTab; label: string; hidden?: boolean }> = [
    { id: 'links', label: t('chrome.brokenLinksTab') },
    { id: 'share', label: t('chrome.share'), hidden: isPersonalWork },
    { id: 'trash', label: t('chrome.vaultOptionsTrash'), hidden: !canEdit },
    { id: 'pm', label: 'Myelin', hidden: !canEdit || isPersonalWork },
    { id: 'agent', label: t('chrome.agentTab'), hidden: !canEdit || isPersonalWork },
    { id: 'vault', label: t('chrome.vaultTab') },
  ];

  const createMissing = async (item: BrokenLinkItem) => {
    if (!canEdit) return;
    setBusyTarget(`${item.noteId}:${item.target}`);
    setLinksStatus(t('chrome.creatingNamedNote', { title: item.target }));
    try {
      await onCreateMissingNote(item.target, item.noteId);
      setLinksStatus(t('chrome.createdNamedNote', { title: item.target }));
      await loadBroken();
      onChanged();
    } catch {
      setLinksStatus(t('chrome.couldNotCreateNote'));
    } finally {
      setBusyTarget(null);
    }
  };

  const nameDirty = nameDraft.trim() !== vaultName;
  const slugDirty = slugDraft.trim() !== vaultSlug;
  const visDirty =
    vaultDefaultVis.toLowerCase() !== (defaultVisibility || 'private').toLowerCase();
  const vaultSettingsDirty = nameDirty || slugDirty || visDirty;

  const saveVaultSettings = async () => {
    if (!isOwner || savingVaultSettings) return;
    const nextName = nameDraft.trim();
    const nextSlug = slugDraft.trim();
    const nextVis = vaultDefaultVis.toLowerCase();
    if (!nextName) {
      setVaultStatus(t('chrome.nameCannotBeEmpty'));
      return;
    }
    if (!nextSlug) {
      setVaultStatus(t('chrome.wikiSlugEmpty'));
      return;
    }
    if (!vaultSettingsDirty) {
      setVaultStatus(t('chrome.vaultSettingsUnchanged'));
      return;
    }
    const body: {
      name?: string;
      slug?: string;
      defaultVisibility?: string;
    } = {};
    if (nameDirty) body.name = nextName;
    if (slugDirty) body.slug = nextSlug;
    if (visDirty) body.defaultVisibility = nextVis;

    setSavingVaultSettings(true);
    setVaultStatus(t('chrome.saving'));
    try {
      const res = await fetch(`/api/vaults/${vaultId}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setVaultStatus(
          data.message ||
            (slugDirty
              ? t('chrome.failedUpdateWikiSlug')
              : nameDirty
                ? t('chrome.failedRenameVault')
                : t('chrome.failedUpdateVisibility'))
        );
        return;
      }
      setVaultStatus(t('chrome.vaultSettingsSaved'));
      onChanged();
    } catch {
      setVaultStatus(t('chrome.failedUpdateVisibility'));
    } finally {
      setSavingVaultSettings(false);
    }
  };

  const downloadExportBlob = async (endpoint: string, fallbackName: string) => {
    const res = await fetch(endpoint, { credentials: 'include' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setVaultStatus((data as { message?: string }).message || t('chrome.exportFailed'));
      return false;
    }
    const blob = await res.blob();
    const disp = res.headers.get('Content-Disposition') || '';
    const match = /filename="([^"]+)"/.exec(disp);
    const fileName = match?.[1] || fallbackName;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    const noteCount = res.headers.get('X-Synapse-Note-Count') || '?';
    const images = res.headers.get('X-Synapse-Image-Count') || '?';
    setVaultStatus(t('chrome.exportedSummary', { notes: noteCount, images }));
    return true;
  };

  const exportZip = async () => {
    setExporting(true);
    setVaultStatus(t('chrome.exporting'));
    try {
      await downloadExportBlob(
        `/api/vaults/${vaultId}/export-zip`,
        `${vaultName || 'vault'}.zip`
      );
    } catch {
      setVaultStatus(t('chrome.exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  const leaveVault = async () => {
    const res = await fetch(`/api/vaults/${vaultId}/leave`, {
      method: 'POST',
      credentials: 'include',
    });
    const data = await res.json();
    if (!res.ok) {
      setVaultStatus(data.message || t('chrome.couldNotLeaveVault'));
      setLeaveOpen(false);
      return;
    }
    setLeaveOpen(false);
    onClose();
    router.push('/');
  };

  const deleteVault = async () => {
    setDeletingVault(true);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/delete`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmName: deleteConfirm }),
      });
      const data = await res.json();
      if (!res.ok) {
        setVaultStatus(data.message || t('chrome.deleteFailed'));
        return;
      }
      setDeleteOpen(false);
      onClose();
      router.push('/');
    } finally {
      setDeletingVault(false);
    }
  };

  const restoreNote = async (id: number) => {
    setTrashBusy(id);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${id}/restore`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        setVaultStatus(data.message || t('chrome.restoreFailed'));
        return;
      }
      await loadTrash();
      onChanged();
      setVaultStatus(t('chrome.noteRestored'));
    } finally {
      setTrashBusy(null);
    }
  };

  const purgeNote = async (id: number) => {
    setTrashBusy(id);
    try {
      const res = await fetch(`/api/vaults/${vaultId}/notes/${id}?hard=1`, {
        method: 'DELETE',
        credentials: 'include',
      });
      const data = await res.json();
      if (!res.ok) {
        setVaultStatus(data.message || t('chrome.deleteFailed'));
        return;
      }
      await loadTrash();
      setVaultStatus(t('chrome.deleteForever'));
    } finally {
      setTrashBusy(null);
    }
  };

  const displayTrashPath = (path: string, id: number) => {
    const prefix = `__trash__/${id}/`;
    return path.startsWith(prefix) ? path.slice(prefix.length) : path;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="flex h-[min(860px,100dvh)] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-[var(--border)] bg-[var(--panel)] shadow-2xl sm:h-[min(860px,92vh)] sm:rounded-2xl pb-[env(safe-area-inset-bottom)]"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border)] px-5 py-4">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">{t('chrome.vaultOptions')}</h2>
            <p className="mt-1 text-sm text-[var(--muted)]">
              {t('chrome.vaultOptionsSubtitle', { name: vaultName })}
            </p>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose}>
            {t('common.close')}
          </button>
        </header>

        <div className="flex shrink-0 gap-1 border-b border-[var(--border)] px-4 pt-2">
          {tabs
            .filter((tabItem) => !tabItem.hidden)
            .map((tabItem) => (
              <button
                key={tabItem.id}
                type="button"
                className={`rounded-t-lg px-3 py-2 text-sm transition ${
                  tab === tabItem.id
                    ? 'bg-[var(--surface)] font-medium text-[var(--text)] ring-1 ring-[var(--border)]'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
                onClick={() => setTab(tabItem.id)}
              >
                {tabItem.label}
                {tabItem.id === 'links' && broken.length > 0 ? ` (${broken.length})` : ''}
                {tabItem.id === 'trash' && trash.length > 0 ? ` (${trash.length})` : ''}
              </button>
            ))}
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          {tab === 'links' && (
            <div className="flex h-full min-h-0 flex-col">
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-5 py-3">
                <p className="text-sm text-[var(--muted)]">
                  {loadingLinks
                    ? t('chrome.scanningVault')
                    : broken.length === 0
                      ? t('chrome.noBrokenWikilinks')
                      : t('chrome.brokenLinksSummary', {
                          count: broken.length,
                          unique: uniqueTargets,
                        })}
                </p>
                <button
                  type="button"
                  className="btn-ghost py-1 text-xs"
                  disabled={loadingLinks}
                  onClick={() => void loadBroken()}
                >
                  {t('chrome.refresh')}
                </button>
              </div>
              <div className="min-h-0 flex-1 space-y-3 overflow-auto p-5">
                {linksError && (
                  <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                    {linksError}
                  </p>
                )}
                {!loadingLinks && grouped.length === 0 && !linksError && (
                  <p className="rounded-xl border border-dashed border-[var(--border)] px-4 py-10 text-center text-sm text-[var(--muted)]">
                    {t('chrome.allWikilinksResolve')}
                  </p>
                )}
                {grouped.map((g) => (
                  <section
                    key={g.noteId}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/40 p-3"
                  >
                    <button
                      type="button"
                      className="text-left text-sm font-medium text-[var(--accent-soft)] hover:underline"
                      onClick={() => {
                        onOpenNote(g.noteId);
                        onClose();
                      }}
                    >
                      {g.noteTitle}
                    </button>
                    <p className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                      {g.notePath.replace(/\.md$/i, '')}
                    </p>
                    <ul className="mt-2 space-y-1.5">
                      {g.links.map((link) => (
                        <li
                          key={`${link.noteId}:${link.target}`}
                          className="flex flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]/60"
                        >
                          <code className="min-w-0 flex-1 truncate text-xs text-[var(--danger)]">
                            [[{link.target}]]
                          </code>
                          {canEdit && (
                            <button
                              type="button"
                              className="btn-primary py-1 text-xs"
                              disabled={busyTarget === `${link.noteId}:${link.target}`}
                              onClick={() => void createMissing(link)}
                            >
                              {busyTarget === `${link.noteId}:${link.target}`
                                ? t('home.creating')
                                : t('chrome.createNote')}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
              {linksStatus && (
                <footer className="shrink-0 border-t border-[var(--border)] px-5 py-2 text-xs text-[var(--muted)]">
                  {linksStatus}
                </footer>
              )}
            </div>
          )}

          {tab === 'share' && (
            <VaultShareModal
              open
              embedded
              vaultId={vaultId}
              vaultName={vaultName}
              isOwner={isOwner}
              canManage={isOwner}
              onClose={onClose}
            />
          )}

          {tab === 'trash' && canEdit && (
            <div className="flex h-full min-h-0 flex-col">
              <div className="border-b border-[var(--border)] px-5 py-3 text-sm text-[var(--muted)]">
                {t('chrome.trashSoftDeletedHint')}
              </div>
              <div className="min-h-0 flex-1 space-y-2 overflow-auto p-5">
                {loadingTrash && (
                  <p className="text-sm text-[var(--muted)]">{t('chrome.loadingTrash')}</p>
                )}
                {!loadingTrash && trash.length === 0 && (
                  <p className="rounded-xl border border-dashed border-[var(--border)] px-4 py-10 text-center text-sm text-[var(--muted)]">
                    {t('chrome.trashEmpty')}
                  </p>
                )}
                {trash.map((n) => (
                  <div
                    key={n.Id}
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)]/40 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{n.Title}</p>
                      <p className="truncate font-mono text-[11px] text-[var(--muted)]">
                        {displayTrashPath(n.Path, n.Id)}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn-primary py-1 text-xs"
                      disabled={trashBusy === n.Id}
                      onClick={() => void restoreNote(n.Id)}
                    >
                      {t('chrome.restore')}
                    </button>
                    <button
                      type="button"
                      className="btn-danger py-1 text-xs"
                      disabled={trashBusy === n.Id}
                      onClick={() => void purgeNote(n.Id)}
                    >
                      {t('chrome.deleteForever')}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'pm' && canEdit && (
            <VaultPmSettingsModal
              open
              embedded
              vaultId={vaultId}
              vaultName={vaultName}
              pmProjectId={pmProjectId}
              pmProjectName={pmProjectName}
              pmProjectOpenUrl={pmProjectOpenUrl}
              pmOrganizationId={pmOrganizationId}
              pmAutoAssignOnCreate={pmAutoAssignOnCreate}
              pmDefaultSprintId={pmDefaultSprintId}
              isOwner={isOwner}
              onClose={onClose}
              onChanged={onChanged}
              onNotesMutated={onNotesMutated}
              onStatus={onStatus}
              notes={notes}
              onOpenNote={(id) => {
                onOpenNote(id);
                onClose();
              }}
            />
          )}

          {tab === 'agent' && canEdit && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4 sm:p-5">
              <VaultAgentDocsPanel vaultId={vaultId} canEdit={canEdit} onStatus={onStatus} />
            </div>
          )}

          {tab === 'vault' && (
            <div className="flex h-full min-h-0 flex-col">
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
                <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/40 p-3 sm:p-4">
                  <div className="space-y-2.5">
                    <label
                      className="grid gap-1 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-center sm:gap-3"
                      title={t('chrome.vaultNameHint')}
                    >
                      <span className="text-xs font-medium text-[var(--muted)]">
                        {t('chrome.vaultNameHeading')}
                      </span>
                      <input
                        className="input w-full max-w-md py-1.5 text-sm"
                        value={nameDraft}
                        disabled={!isOwner || savingVaultSettings}
                        onChange={(e) => setNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void saveVaultSettings();
                          }
                        }}
                        maxLength={255}
                        aria-label={t('home.vaultName')}
                      />
                    </label>

                    <label
                      className="grid gap-1 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-center sm:gap-3"
                      title={t('chrome.wikiSlugHint')}
                    >
                      <span className="text-xs font-medium text-[var(--muted)]">
                        {t('chrome.wikiSlugHeading')}
                      </span>
                      <div className="flex max-w-md items-center gap-1">
                        <span className="shrink-0 text-xs text-[var(--muted)]">/w/</span>
                        <input
                          className="input w-full py-1.5 font-mono text-sm"
                          value={slugDraft}
                          disabled={!isOwner || savingVaultSettings}
                          onChange={(e) => setSlugDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void saveVaultSettings();
                            }
                          }}
                          maxLength={255}
                          spellCheck={false}
                          autoComplete="off"
                          aria-label={t('chrome.wikiSlugLabel')}
                        />
                      </div>
                    </label>

                    <label
                      className="grid gap-1 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-center sm:gap-3"
                      title={t('chrome.wikiAudienceHint')}
                    >
                      <span className="text-xs font-medium text-[var(--muted)]">
                        {t('chrome.vaultWikiAudience')}
                      </span>
                      <select
                        className="input w-full max-w-md py-1.5 text-sm"
                        value={vaultDefaultVis}
                        disabled={!isOwner || savingVaultSettings}
                        onChange={(e) => setVaultDefaultVis(e.target.value)}
                        aria-label={t('chrome.vaultWikiAudience')}
                      >
                        <option value="private">{t('chrome.visPrivateDetail')}</option>
                        <option value="authenticated">{t('chrome.visAuthenticatedDetail')}</option>
                        <option value="unlisted">{t('chrome.visUnlistedDetail')}</option>
                        <option value="public">{t('chrome.visPublicDetail')}</option>
                      </select>
                    </label>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn-primary py-1.5 text-sm"
                      disabled={
                        !isOwner ||
                        savingVaultSettings ||
                        !nameDraft.trim() ||
                        !slugDraft.trim() ||
                        !vaultSettingsDirty
                      }
                      onClick={() => void saveVaultSettings()}
                    >
                      {savingVaultSettings ? t('chrome.saving') : t('common.save')}
                    </button>
                    {!isOwner && (
                      <p className="text-xs text-[var(--muted)]">{t('chrome.onlyOwnerChange')}</p>
                    )}
                  </div>
                </section>

                {canEdit && (
                  <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/40 p-3 sm:p-4">
                    <h3 className="text-sm font-semibold">{t('chrome.indexNoteTitle')}</h3>
                    <p className="mt-1 text-xs text-[var(--muted)]">{t('chrome.indexNoteHint')}</p>
                    <button
                      type="button"
                      className="btn-primary mt-3 py-1.5 text-sm"
                      disabled={indexBusy}
                      onClick={() => {
                        void (async () => {
                          setIndexBusy(true);
                          try {
                            const res = await fetch(`/api/vaults/${vaultId}/index/refresh`, {
                              method: 'POST',
                              credentials: 'include',
                            });
                            const json = await res.json();
                            if (!res.ok) {
                              onStatus?.(json.message || t('chrome.indexRefreshFailed'));
                              setVaultStatus(json.message || t('chrome.indexRefreshFailed'));
                              return;
                            }
                            onStatus?.(t('chrome.indexRefreshed'));
                            setVaultStatus(t('chrome.indexRefreshed'));
                            onChanged();
                            const noteId = Number(json.data?.noteId);
                            if (noteId) {
                              onOpenNote(noteId);
                              onClose();
                            }
                          } finally {
                            setIndexBusy(false);
                          }
                        })();
                      }}
                    >
                      {indexBusy ? t('common.loading') : t('chrome.refreshIndexNote')}
                    </button>
                  </section>
                )}

                <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/40 p-3 sm:p-4">
                  <h3 className="text-sm font-semibold">{t('chrome.vaultOptionsExport')}</h3>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-primary py-1.5 text-sm"
                      title={t('chrome.exportZipHint')}
                      disabled={exporting}
                      onClick={() => void exportZip()}
                    >
                      {exporting ? t('chrome.exporting') : t('chrome.exportZip')}
                    </button>
                    <button
                      type="button"
                      className="btn-ghost py-1.5 text-sm"
                      title={t('chrome.exportStaticWikiHint')}
                      disabled={exporting}
                      onClick={() => setStaticWikiExportOpen(true)}
                    >
                      {t('chrome.exportStaticWiki')}
                    </button>
                  </div>
                </section>

                {!isOwner && (
                  <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)]/40 p-3 sm:p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold">{t('chrome.leaveVault')}</h3>
                        <p className="mt-0.5 text-xs text-[var(--muted)]">{t('chrome.leaveVaultHint')}</p>
                      </div>
                      <button
                        type="button"
                        className="btn-danger shrink-0 py-1.5 text-sm"
                        onClick={() => setLeaveOpen(true)}
                      >
                        {t('chrome.leaveVault')}
                      </button>
                    </div>
                  </section>
                )}

                {isOwner && !isPersonalWork && (
                  <section className="rounded-xl border border-red-500/30 bg-red-500/5 p-3 sm:p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-red-300">{t('chrome.deleteVault')}</h3>
                        <p className="mt-0.5 text-xs text-[var(--muted)]">{t('chrome.deleteVaultHint')}</p>
                      </div>
                      <button
                        type="button"
                        className="btn-danger shrink-0 py-1.5 text-sm"
                        onClick={() => setDeleteOpen(true)}
                      >
                        {t('chrome.deleteVault')}…
                      </button>
                    </div>
                  </section>
                )}
              </div>
              {vaultStatus && (
                <footer className="shrink-0 border-t border-[var(--border)] px-5 py-2 text-xs text-[var(--muted)]">
                  {vaultStatus}
                </footer>
              )}
            </div>
          )}
        </div>
      </div>

      <StaticWikiExportModal
        open={staticWikiExportOpen}
        vaultId={vaultId}
        vaultName={vaultName}
        defaultVisibility={defaultVisibility}
        notes={notes}
        onClose={() => setStaticWikiExportOpen(false)}
        onExported={({ notes: noteCount, images }) => {
          setVaultStatus(t('chrome.exportedSummary', { notes: noteCount, images }));
        }}
      />

      <ConfirmModal
        open={leaveOpen}
        title={t('chrome.leaveVault')}
        message={t('chrome.leaveVaultMessage', { name: vaultName })}
        confirmLabel={t('chrome.leave')}
        danger
        onConfirm={() => void leaveVault()}
        onCancel={() => setLeaveOpen(false)}
      />

      {deleteOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-xl border border-[var(--border)] bg-[var(--panel)] p-5 shadow-2xl"
          >
            <h3 className="text-lg font-semibold tracking-tight">{t('chrome.deleteVault')}</h3>
            <p className="mt-2 text-sm text-[var(--muted)]">
              {t('chrome.deleteVaultTypeConfirm', { name: vaultName })}
            </p>
            <input
              className="input mt-3 w-full"
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              placeholder={vaultName}
              autoFocus
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                className="btn-ghost"
                disabled={deletingVault}
                onClick={() => {
                  setDeleteOpen(false);
                  setDeleteConfirm('');
                }}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={deletingVault || deleteConfirm !== vaultName}
                onClick={() => void deleteVault()}
              >
                {deletingVault ? t('chrome.deleting') : t('chrome.deleteForever')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
