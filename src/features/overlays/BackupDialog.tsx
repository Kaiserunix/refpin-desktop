import { useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import clsx from 'clsx';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FileJson,
  Loader2,
  Upload,
  X,
} from 'lucide-react';
import { describeError, formatMessage, message, useI18n, type DisplayMessage } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';
import {
  buildArchiveBackup,
  buildArchiveFileName,
  MAX_ARCHIVE_BACKUP_BYTES,
  restoreArchiveBackup,
} from '../../services/archiveBackup';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { ModalDialog } from '../../ui/ModalDialog';

export interface BackupDialogProps {
  open: boolean;
  onClose: () => void;
  onImported?: () => void;
}

type BackupTab = 'export' | 'import';

interface StatusNotice {
  ok: boolean;
  notice: DisplayMessage;
}

export function BackupDialog({ open, onClose, onImported }: BackupDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const showToast = useOverlayStore((s) => s.showToast);

  const [tab, setTab] = useState<BackupTab>('export');
  const [includeTranslations, setIncludeTranslations] = useState(true);
  const [includeApiKey, setIncludeApiKey] = useState(false);
  const [working, setWorking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<StatusNotice | null>(null);

  // Always reset sensitive toggle & transient feedback whenever the modal opens or closes.
  useEffect(() => {
    if (!open) {
      setIncludeApiKey(false);
      setWorking(false);
      setDragging(false);
      setStatus(null);
    }
  }, [open]);

  const handleExport = async () => {
    if (working) return;
    setWorking(true);
    setStatus(null);
    try {
      const payload = await buildArchiveBackup({
        includeApiKey,
        includeTranslations,
      });
      const serialized = JSON.stringify(payload, null, 2);
      const bytes = new TextEncoder().encode(serialized);
      const saved = await desktopAdapter.saveExportFile(buildArchiveFileName(), bytes, 'json');
      if (saved) {
        const notice = message('backup.exported');
        setStatus({ ok: true, notice });
        showToast(notice);
      }
    } catch (err) {
      setStatus({
        ok: false,
        notice: describeError(err, message('backup.exportFailed')),
      });
    } finally {
      setWorking(false);
    }
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file || working) return;
    setStatus(null);

    if (file.size > MAX_ARCHIVE_BACKUP_BYTES) {
      setStatus({ ok: false, notice: message('backup.tooLarge') });
      return;
    }

    setWorking(true);
    try {
      const text = await file.text();
      const result = await restoreArchiveBackup(text);
      await usePreferencesStore.getState().hydrate();
      const summaryMessage = message('backup.importedSummary', {
        papers: result.papersImported,
        translations: result.translationsImported,
      });
      setStatus({ ok: true, notice: summaryMessage });
      showToast(summaryMessage);
      onImported?.();
    } catch (err) {
      setStatus({
        ok: false,
        notice: describeError(err, message('backup.importFailed')),
      });
    } finally {
      setWorking(false);
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    void handleImportFile(file);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    void handleImportFile(file);
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      titleId={titleId}
      className="w-[min(30rem,94vw)] overflow-hidden"
    >
      <div className="p-5 text-xs text-paper-ink">
        {/* Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Archive className="h-4 w-4 text-paper-gold" />
            <h2 id={titleId} className="text-sm font-semibold tracking-tight">
              {t('backup.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-lg p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Quiet underline Export / Import tabs */}
        <div
          role="tablist"
          aria-label={t('backup.title')}
          className="mt-3 flex items-center gap-4 border-b border-[color:var(--hairline)]"
        >
          {(
            [
              ['export', t('backup.tabExport')],
              ['import', t('backup.tabImport')],
            ] as const
          ).map(([id, label]) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setTab(id);
                  setStatus(null);
                }}
                className={clsx(
                  'relative pb-2.5 pt-1 text-xs transition-colors',
                  active
                    ? 'font-medium text-paper-ink'
                    : 'text-paper-muted hover:text-paper-ink',
                )}
              >
                {label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] rounded-full bg-paper-gold"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Export Panel */}
        {tab === 'export' && (
          <div role="tabpanel" className="mt-4 space-y-4">
            <p className="leading-relaxed text-paper-muted">{t('backup.exportHint')}</p>

            <div className="divide-y divide-[color:var(--hairline)] border-y border-[color:var(--hairline)]">
              <label className="flex cursor-pointer items-center gap-2.5 py-2.5 text-paper-ink">
                <input
                  type="checkbox"
                  checked={includeTranslations}
                  disabled={working}
                  onChange={(e) => setIncludeTranslations(e.target.checked)}
                  className="accent-paper-gold"
                />
                <span>{t('backup.includeTranslations')}</span>
              </label>

              <label className="flex cursor-pointer items-center gap-2.5 py-2.5 text-paper-ink">
                <input
                  type="checkbox"
                  checked={includeApiKey}
                  disabled={working}
                  onChange={(e) => setIncludeApiKey(e.target.checked)}
                  className="accent-paper-gold"
                />
                <span>{t('backup.includeKey')}</span>
              </label>
            </div>

            {includeApiKey && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-[color:var(--amber-line)] bg-[var(--amber-soft)] p-2.5 text-[11px] leading-relaxed text-paper-goldtext"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-paper-gold" />
                <span>{t('backup.keyRisk')}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[color:var(--hairline-strong)] px-3 py-1.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                {t('common.close')}
              </button>
              <button
                type="button"
                disabled={working}
                onClick={() => void handleExport()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3.5 py-1.5 font-medium text-[#fffaf2] transition-colors hover:bg-amber-800 disabled:opacity-50"
              >
                {working ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>{working ? t('backup.working') : t('backup.download')}</span>
              </button>
            </div>
          </div>
        )}

        {/* Import Panel */}
        {tab === 'import' && (
          <div role="tabpanel" className="mt-4 space-y-4">
            <p className="leading-relaxed text-paper-muted">{t('backup.importHint')}</p>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              className={clsx(
                'flex flex-col items-center justify-center gap-3 rounded-xl border p-6 text-center transition-colors',
                dragging
                  ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)]'
                  : 'border-[color:var(--hairline-strong)] bg-[var(--hover-wash)]',
              )}
            >
              <FileJson className="h-6 w-6 text-paper-gold" />
              <button
                type="button"
                disabled={working}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3.5 py-1.5 font-medium text-[#fffaf2] transition-colors hover:bg-amber-800 disabled:opacity-50"
              >
                {working ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>{working ? t('backup.working') : t('backup.choose')}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFileChange}
                className="hidden"
              />
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[color:var(--hairline-strong)] px-3 py-1.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                {t('common.close')}
              </button>
            </div>
          </div>
        )}

        {/* Result / Error feedback */}
        {status && (
          <div
            role={status.ok ? 'status' : 'alert'}
            className={clsx(
              'mt-3.5 flex items-start gap-2 rounded-lg border p-2.5 text-[11px] leading-relaxed',
              status.ok
                ? 'border-[color:var(--amber-line)] bg-[var(--amber-soft)] text-paper-ink'
                : 'border-red-500/35 bg-red-500/10 text-paper-ink',
            )}
          >
            {status.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-paper-gold" />
            ) : (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
            )}
            <span>{formatMessage(status.notice)}</span>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
