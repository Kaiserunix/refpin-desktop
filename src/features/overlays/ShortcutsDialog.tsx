import { useId } from 'react';
import { Keyboard, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../../ui/ModalDialog';

export interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  keys: string[];
  label: string;
}

interface ShortcutCategory {
  id: string;
  title: string;
  rows: ShortcutRow[];
}

export function ShortcutsDialog({ open, onClose }: ShortcutsDialogProps) {
  const { t } = useI18n();
  const titleId = useId();

  const categories: ShortcutCategory[] = [
    {
      id: 'navigation',
      title: t('shortcuts.categoryNavigation'),
      rows: [
        { keys: ['Ctrl', 'O'], label: t('shortcuts.openPdf') },
        { keys: ['Ctrl', 'W'], label: t('shortcuts.closeTab') },
        { keys: ['Ctrl', 'K'], label: t('shortcuts.palette') },
        { keys: ['Ctrl', 'F'], label: t('shortcuts.search') },
        { keys: ['Alt', '← / →'], label: t('shortcuts.history') },
        { keys: ['['], label: t('shortcuts.assets') },
        { keys: [']'], label: t('shortcuts.dock') },
        { keys: ['Ctrl', '+ / − / 0'], label: t('shortcuts.zoom') },
      ],
    },
    {
      id: 'translation',
      title: t('shortcuts.categoryReading'),
      rows: [
        { keys: ['T'], label: t('shortcuts.translate') },
        { keys: ['Alt'], label: t('shortcuts.peekOriginal') },
      ],
    },
    {
      id: 'tools',
      title: t('shortcuts.categoryPanels'),
      rows: [
        { keys: ['R'], label: t('shortcuts.ruler') },
        { keys: ['↑ / ↓'], label: t('shortcuts.rulerStep') },
        { keys: ['S'], label: t('shortcuts.snip') },
        { keys: ['G'], label: t('theme.keepFigureColor') },
        { keys: ['?'], label: t('shortcuts.help') },
        { keys: ['Esc'], label: t('shortcuts.close') },
      ],
    },
  ];

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      titleId={titleId}
      className="w-[min(34rem,94vw)] overflow-hidden"
    >
      <div className="flex max-h-[82vh] flex-col bg-paper-card text-paper-ink">
        <div className="flex items-center justify-between gap-2 border-b border-paper-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-paper-gold" />
            <h2 id={titleId} className="text-sm font-semibold">
              {t('shortcuts.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-md p-1 text-paper-muted transition hover:bg-paper-bg hover:text-paper-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          {categories.map((category) => (
            <section key={category.id} aria-labelledby={`${titleId}-${category.id}`}>
              <h3
                id={`${titleId}-${category.id}`}
                className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-paper-goldtext"
              >
                {category.title}
              </h3>
              <div className="divide-y divide-paper-border/70 rounded-xl border border-paper-border bg-paper-bg/40">
                {category.rows.map((row) => (
                  <div
                    key={`${category.id}-${row.keys.join('+')}`}
                    className="flex items-center justify-between gap-4 px-3 py-2 text-xs"
                  >
                    <span className="text-paper-ink">{row.label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {row.keys.map((part, idx) => (
                        <span key={`${part}-${idx}`} className="inline-flex items-center gap-1">
                          {idx > 0 && <span className="text-[10px] text-paper-muted">+</span>}
                          <kbd className="rounded-md border border-paper-border bg-paper-card px-1.5 py-0.5 font-mono text-[11px] font-medium text-paper-ink shadow-sm">
                            {part}
                          </kbd>
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </ModalDialog>
  );
}
