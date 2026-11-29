import clsx from 'clsx';
import { FileText, FolderOpen, Loader2, Plus, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { useTabsStore } from '../../state/tabsStore';
import { abortTabJob } from '../../services/paperSession';
import { RefPinLogoMark } from '../reader/RefPinLogoMark';

interface TabBarProps {
  onOpenLocalPicker: () => void;
}

export function TabBar({ onOpenLocalPicker }: TabBarProps) {
  const { t } = useI18n();
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const activateTab = useTabsStore((s) => s.activateTab);
  const closeTab = useTabsStore((s) => s.closeTab);

  return (
    <div
      role="tablist"
      aria-label={t('tabs.openPapers')}
      className="flex h-9 shrink-0 select-none items-center gap-1 border-b border-paper-border bg-paper-bg px-2"
    >
      <button
        type="button"
        onClick={() => activateTab(null)}
        aria-selected={activeTabId === null}
        role="tab"
        title={t('reader.home')}
        className={clsx(
          'flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors',
          activeTabId === null
            ? 'bg-paper-card text-paper-ink shadow-sm ring-1 ring-paper-border/90'
            : 'text-paper-muted hover:bg-paper-card/60 hover:text-paper-ink',
        )}
      >
        <RefPinLogoMark variant="micro" className="h-4 w-4" />
        <span className="tracking-wide">RefPin</span>
      </button>

      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={active}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  abortTabJob(tab.id);
                  closeTab(tab.id);
                }
              }}
              className={clsx(
                'group flex h-7 max-w-[230px] shrink-0 items-center gap-1.5 rounded-md pl-2.5 pr-1 text-xs transition',
                active
                  ? 'bg-paper-card text-paper-ink shadow-sm ring-1 ring-paper-border'
                  : 'text-paper-muted hover:bg-paper-card/60 hover:text-paper-ink',
              )}
            >
              <button
                type="button"
                onClick={() => activateTab(tab.id)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                title={tab.filePath || tab.fileName}
              >
                {tab.isOpening || tab.isParsing ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-paper-gold" />
                ) : (
                  <FileText className="h-3 w-3 shrink-0 text-paper-muted" />
                )}
                <span className="truncate font-medium">{tab.fileName}</span>
              </button>
              <button
                type="button"
                aria-label={`${t('common.close')} ${tab.fileName}`}
                title={t('common.close')}
                onClick={(e) => {
                  e.stopPropagation();
                  abortTabJob(tab.id);
                  closeTab(tab.id);
                }}
                className="rounded p-0.5 text-paper-muted opacity-60 transition hover:bg-paper-bg hover:text-paper-ink group-hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={onOpenLocalPicker}
        title={t('tabs.openPdf')}
        aria-label={t('tabs.openPdf')}
        className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-paper-muted transition hover:bg-paper-card hover:text-paper-ink"
      >
        <Plus className="h-3.5 w-3.5" />
        <FolderOpen className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
