'use client';

import { useEffect, useMemo, useState } from 'react';
import type { NoteResolveEntry } from '@/lib/notePaths';
import { useI18n } from '@/lib/i18n/provider';

export type StaticWikiExportNote = NoteResolveEntry & {
  /** Raw note Visibility; null/empty = vault default (not explicitly private). */
  visibility?: string | null;
};

function isExplicitlyPrivate(note: StaticWikiExportNote): boolean {
  return String(note.visibility || '').trim().toLowerCase() === 'private';
}

function defaultSelectedIds(notes: StaticWikiExportNote[]): Set<number> {
  return new Set(notes.filter((n) => !isExplicitlyPrivate(n)).map((n) => n.id));
}

interface StaticWikiExportModalProps {
  open: boolean;
  vaultId: string;
  vaultName: string;
  /** Vault default visibility label source (e.g. private). */
  defaultVisibility?: string;
  notes: StaticWikiExportNote[];
  onClose: () => void;
  onExported?: (summary: { notes: string; images: string }) => void;
}

/** Same labels as the note visibility select in the vault editor. */
function visibilityLabel(
  t: (key: string, vars?: Record<string, string | number>) => string,
  visibility: string | null | undefined,
  vaultDefault: string
): string {
  const raw = String(visibility || '').trim().toLowerCase();
  if (!raw) {
    return t('chrome.visibilityDefault', { value: vaultDefault || 'private' });
  }
  if (raw === 'public') return t('chrome.visPublic');
  if (raw === 'authenticated') return t('chrome.visAuthenticated');
  if (raw === 'unlisted') return t('chrome.visUnlisted');
  if (raw === 'private') return t('chrome.visPrivate');
  return raw;
}

export default function StaticWikiExportModal({
  open,
  vaultId,
  vaultName,
  defaultVisibility = 'private',
  notes,
  onClose,
  onExported,
}: StaticWikiExportModalProps) {
  const { t } = useI18n();
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const vaultDefault = String(defaultVisibility || 'private').toLowerCase();

  const notesSorted = useMemo(
    () =>
      [...notes].sort((a, b) =>
        String(a.path || a.title).localeCompare(String(b.path || b.title), undefined, {
          sensitivity: 'base',
        })
      ),
    [notes]
  );

  useEffect(() => {
    if (!open) return;
    setSelectedIds(defaultSelectedIds(notes));
    setError('');
    setBusy(false);
  }, [open, notes]);

  const selectedCount = notesSorted.reduce(
    (n, note) => n + (selectedIds.has(note.id) ? 1 : 0),
    0
  );
  const allSelected =
    notesSorted.length > 0 && selectedCount === notesSorted.length;

  const toggle = (noteId: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(noteId)) next.delete(noteId);
      else next.add(noteId);
      return next;
    });
  };

  const exportWiki = async () => {
    if (notesSorted.length === 0) {
      setError(t('chrome.exportStaticWikiNoNotes'));
      return;
    }
    if (selectedCount === 0) {
      setError(t('chrome.exportStaticWikiNeedSelection'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const noteIds = allSelected
        ? undefined
        : notesSorted.filter((n) => selectedIds.has(n.id)).map((n) => n.id);
      const res = await fetch(`/api/vaults/${vaultId}/export-static-wiki`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(noteIds ? { noteIds } : {}),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError((data as { message?: string }).message || t('chrome.exportFailed'));
        return;
      }
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const match = /filename="([^"]+)"/.exec(disp);
      const fileName = match?.[1] || `${vaultName || 'vault'}-wiki.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      const noteCount = res.headers.get('X-Synapse-Note-Count') || '?';
      const images = res.headers.get('X-Synapse-Image-Count') || '?';
      onExported?.({ notes: noteCount, images });
      onClose();
    } catch {
      setError(t('chrome.exportFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="static-wiki-export-title"
        className="flex max-h-[min(90vh,40rem)] w-full max-w-lg flex-col rounded-xl border border-[var(--border)] bg-[var(--panel)] shadow-2xl shadow-black/40"
      >
        <header className="shrink-0 border-b border-[var(--border)] px-5 py-4">
          <h2 id="static-wiki-export-title" className="text-lg font-semibold tracking-tight">
            {t('chrome.exportStaticWikiModalTitle')}
          </h2>
          <p className="mt-1 text-sm text-[var(--muted)]">{t('chrome.exportStaticWikiModalHint')}</p>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-2 px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-[var(--muted)]">
              {t('chrome.exportStaticWikiSelectedCount', {
                selected: selectedCount,
                total: notesSorted.length,
              })}
            </span>
            <div className="flex flex-wrap gap-1">
              <button
                type="button"
                className="btn-ghost px-2 py-0.5 text-xs"
                disabled={busy || notesSorted.length === 0 || allSelected}
                onClick={() => setSelectedIds(new Set(notesSorted.map((n) => n.id)))}
              >
                {t('chrome.exportStaticWikiSelectAll')}
              </button>
              <button
                type="button"
                className="btn-ghost px-2 py-0.5 text-xs"
                disabled={busy || selectedCount === 0}
                onClick={() => setSelectedIds(new Set())}
              >
                {t('chrome.exportStaticWikiSelectNone')}
              </button>
            </div>
          </div>

          {notesSorted.length === 0 ? (
            <p className="text-sm text-[var(--muted)]">{t('chrome.exportStaticWikiNoNotes')}</p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)]/40 p-1.5">
              {notesSorted.map((note) => {
                const checked = selectedIds.has(note.id);
                return (
                  <li key={note.id}>
                    <label className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-[var(--surface)]">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={checked}
                        disabled={busy}
                        onChange={() => toggle(note.id)}
                      />
                      <span className="min-w-0 flex-1 break-all leading-snug">
                        <span className="text-[var(--text)]">{note.title || note.path || `#${note.id}`}</span>
                        {note.path && note.path !== note.title ? (
                          <span className="mt-0.5 block text-[11px] text-[var(--muted)]">
                            {note.path}
                          </span>
                        ) : null}
                        <span className="mt-0.5 block text-[11px] text-[var(--muted)]">
                          {visibilityLabel(t, note.visibility, vaultDefault)}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}

          {error ? <p className="text-sm text-red-400">{error}</p> : null}
        </div>

        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[var(--border)] px-5 py-4">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || selectedCount === 0}
            onClick={() => void exportWiki()}
          >
            {busy ? t('chrome.exportingStaticWiki') : t('chrome.exportStaticWiki')}
          </button>
        </footer>
      </div>
    </div>
  );
}
