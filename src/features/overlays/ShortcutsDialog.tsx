import { useId } from 'react';
import { ChevronRight, Keyboard, RotateCcw, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../../ui/ModalDialog';
import { replaySampleDiscovery } from '../reader/SampleDiscoveryCard';

export interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  label: string;
  joiner?: '+' | '/';
}

export function ShortcutsDialog({ open, onClose }: ShortcutsDialogProps) {
  const { t, locale } = useI18n();
  const titleId = useId();
  const isZh = locale === 'zh-CN';

  const coreRows: ShortcutRow[] = [
    { keys: ['Ctrl', 'K'], label: t('shortcuts.palette') },
    { keys: ['Ctrl', 'F'], label: t('shortcuts.search') },
    { keys: ['Ctrl+O', 'Ctrl+W'], label: t('shortcuts.openClose'), joiner: '/' },
    { keys: ['T'], label: t('shortcuts.translate') },
    { keys: ['Alt'], label: t('shortcuts.peekOriginal') },
    { keys: ['S'], label: t('shortcuts.snip') },
    {
      keys: ['Space', isZh ? '拖拽' : 'Drag'],
      label: isZh ? '按住平移无限画布视野' : 'Pan infinite canvas viewport',
    },
    { keys: ['Ctrl+Z', 'Del'], label: t('shortcuts.canvasUndoDelete'), joiner: '/' },
    {
      keys: ['Esc'],
      label: isZh
        ? '逐层关闭浮窗 / 搜索 / 抽屉 / 框选'
        : 'Step-back close popover, search, drawer, or snip',
    },
  ];

  const advancedRows: ShortcutRow[] = [
    {
      keys: ['[', ']'],
      label: isZh ? '三空间步进：纯读 ↔ 分屏 ↔ 全画布' : 'Step workspace stage: Read ↔ Split ↔ Canvas',
      joiner: '/',
    },
    { keys: ['Alt', '← / →'], label: t('shortcuts.history') },
    { keys: ['Ctrl', '+ / − / 0'], label: t('shortcuts.zoom') },
    { keys: ['Ctrl', ','], label: t('shortcuts.settings') },
    { keys: ['Ctrl', 'Tab'], label: t('shortcuts.switchTab') },
    { keys: ['Shift', 'R'], label: t('palette.switchReaderMode') },
    { keys: ['I'], label: t('palette.openTermInspector') },
    { keys: ['R', '↑ / ↓'], label: `${t('shortcuts.ruler')} · ${t('shortcuts.rulerStep')}`, joiner: '/' },
    { keys: ['G'], label: t('theme.keepFigureColor') },
    { keys: ['?'], label: t('shortcuts.help') },
  ];

  const renderRows = (rows: ShortcutRow[], prefix: string) => (
    <div className="divide-y divide-[color:var(--hairline)] border-t border-[color:var(--hairline)]">
      {rows.map((row) => {
        const sep = row.joiner ?? '+';
        return (
          <div
            key={`${prefix}-${row.keys.join(sep)}`}
            className="flex items-center justify-between gap-4 py-2 text-xs"
          >
            <span className="text-[var(--paper-ink-2)]">{row.label}</span>
            <span className="flex shrink-0 items-center gap-1">
              {row.keys.map((part, idx) => (
                <span key={`${part}-${idx}`} className="inline-flex items-center gap-1">
                  {idx > 0 && <span className="text-[10px] text-paper-muted">{sep}</span>}
                  <kbd className="rounded-md border border-[color:var(--hairline-strong)] bg-paper-card/80 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-paper-ink">
                    {part}
                  </kbd>
                </span>
              ))}
            </span>
          </div>
        );
      })}
    </div>
  );

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      titleId={titleId}
      className="w-[min(34rem,94vw)] overflow-hidden"
    >
      <div className="flex max-h-[82vh] flex-col text-paper-ink">
        <div className="flex items-center justify-between gap-2 border-b border-[color:var(--hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-paper-gold" aria-hidden="true" />
            <h2 id={titleId} className="text-sm font-semibold tracking-tight">
              {t('shortcuts.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-lg p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <section aria-labelledby={`${titleId}-core`}>
            <h3
              id={`${titleId}-core`}
              className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-paper-muted"
            >
              {t('shortcuts.coreHeading')}
            </h3>
            {renderRows(coreRows, 'core')}
          </section>

          <details
            data-shortcuts-advanced="true"
            className="group rounded-lg border border-[color:var(--hairline)] bg-paper-bg/40 px-3 py-2"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-0.5 text-xs font-medium text-paper-muted transition-colors hover:text-paper-ink [&::-webkit-details-marker]:hidden">
              <span className="inline-flex items-center gap-1.5">
                <ChevronRight
                  className="h-3.5 w-3.5 motion-safe:transition-transform group-open:rotate-90"
                  aria-hidden="true"
                />
                {t('shortcuts.moreSummary', { count: advancedRows.length })}
              </span>
            </summary>
            <div className="mt-2">{renderRows(advancedRows, 'adv')}</div>
          </details>
        </div>

        <div className="flex items-center justify-end border-t border-[color:var(--hairline)] px-5 py-2.5">
          <button
            type="button"
            data-replay-sample-discovery="true"
            onClick={() => {
              replaySampleDiscovery();
              onClose();
            }}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>{t('discovery.replaySample')}</span>
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}
