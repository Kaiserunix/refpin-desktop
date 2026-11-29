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
  const { t, locale } = useI18n();
  const titleId = useId();
  const isZh = locale === 'zh-CN';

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
        {
          keys: ['['],
          label: isZh
            ? '切换空间：画布 → 分屏 → 纯读'
            : 'Step stage left: Full Canvas → Split → Read',
        },
        {
          keys: [']'],
          label: isZh
            ? '切换空间：纯读 → 分屏 → 画布'
            : 'Step stage right: Read → Split → Full Canvas',
        },
        { keys: ['Ctrl', '+ / − / 0'], label: t('shortcuts.zoom') },
      ],
    },
    {
      id: 'canvas',
      title: t('canvas.label'),
      rows: [
        {
          keys: ['Space', isZh ? '拖拽' : 'Drag'],
          label: isZh ? '按住平移无极画布视野' : 'Pan infinite canvas viewport',
        },
        {
          keys: ['Ctrl', 'Z'],
          label: isZh
            ? '撤销画布操作（钉入 / 移动 / 连线 / 删除）'
            : 'Undo canvas action (pin / move / link / remove)',
        },
      ],
    },
    {
      id: 'translation',
      title: t('shortcuts.categoryReading'),
      rows: [
        { keys: ['T'], label: t('shortcuts.translate') },
        { keys: ['Shift', 'R'], label: t('palette.switchReaderMode') },
        { keys: ['I'], label: t('palette.openTermInspector') },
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
        {
          keys: ['Esc'],
          label: isZh
            ? '逐层关闭当前浮窗 / 搜索 / 索引 / 术语 / 框选'
            : 'Step-back close active popover, search, drawer, terms, or snip',
        },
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
      <div className="flex max-h-[82vh] flex-col text-paper-ink">
        <div className="flex items-center justify-between gap-2 border-b border-[color:var(--hairline)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-paper-gold" />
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
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {categories.map((category) => (
            <section key={category.id} aria-labelledby={`${titleId}-${category.id}`}>
              <h3
                id={`${titleId}-${category.id}`}
                className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-paper-muted"
              >
                {category.title}
              </h3>
              <div className="divide-y divide-[color:var(--hairline)] border-t border-[color:var(--hairline)]">
                {category.rows.map((row) => (
                  <div
                    key={`${category.id}-${row.keys.join('+')}`}
                    className="flex items-center justify-between gap-4 py-2 text-xs"
                  >
                    <span className="text-[var(--paper-ink-2)]">{row.label}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      {row.keys.map((part, idx) => (
                        <span key={`${part}-${idx}`} className="inline-flex items-center gap-1">
                          {idx > 0 && <span className="text-[10px] text-paper-muted">+</span>}
                          <kbd className="rounded-md border border-[color:var(--hairline-strong)] bg-paper-card/80 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-paper-ink">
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
