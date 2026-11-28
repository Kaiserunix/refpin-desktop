import { useState } from 'react';
import clsx from 'clsx';
import {
  Download,
  Languages,
  Loader2,
  Minus,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings,
  Sun,
  BookOpenText,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { LanguageToggle } from '../../i18n/LanguageToggle';
import type { Theme, TranslateViewMode } from '../../domain/desktop';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useLayoutStore } from '../../state/layoutStore';

interface TopBarProps {
  fileName: string;
  numPages: number;
  currentPage: number;
  scale: number;
  isParsing: boolean;
  parseProgress: number;
  assetCount: number;
  pinCount: number;
  translating: boolean;
  translatedPages: number;
  onJumpPage: (page: number) => void;
  onZoom: (nextScale: number) => void;
  onFitWidth: () => void;
  onToggleSearch: () => void;
  onOpenTranslateSettings: () => void;
  onExportMarkdown: () => void;
  onExportZip: () => void;
  exporting: boolean;
}

const NEXT_THEME: Record<Theme, Theme> = {
  light: 'sepia',
  sepia: 'dark',
  dark: 'light',
};

const toolBtn =
  'flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-paper-border px-2 py-1 text-xs text-paper-ink transition hover:bg-paper-bg';

export function TopBar({
  fileName,
  numPages,
  currentPage,
  scale,
  isParsing,
  parseProgress,
  assetCount,
  pinCount,
  translating,
  translatedPages,
  onJumpPage,
  onZoom,
  onFitWidth,
  onToggleSearch,
  onOpenTranslateSettings,
  onExportMarkdown,
  onExportZip,
  exporting,
}: TopBarProps) {
  const { t } = useI18n();
  const drawerOpen = useLayoutStore((s) => s.drawerOpen);
  const setDrawerOpen = useLayoutStore((s) => s.setDrawerOpen);
  const dockCollapsed = useLayoutStore((s) => s.dockCollapsed);
  const toggleDockCollapsed = useLayoutStore((s) => s.toggleDockCollapsed);

  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const translateMode = usePreferencesStore((s) => s.translateViewMode);
  const setTranslateMode = usePreferencesStore((s) => s.setTranslateViewMode);

  const [pageInput, setPageInput] = useState('');

  return (
    <header className="relative z-20 flex h-11 shrink-0 items-center gap-2 border-b border-paper-border bg-paper-card px-3">
      <button
        type="button"
        aria-pressed={drawerOpen}
        onClick={() => setDrawerOpen(!drawerOpen)}
        className={clsx(
          toolBtn,
          drawerOpen && 'border-paper-goldborder bg-paper-goldbg text-paper-goldtext',
        )}
        title="论文索引 ( [ )"
      >
        <PanelLeft className="h-3.5 w-3.5" />
        <span className="hidden lg:inline">{t('reader.assets')}</span>
        <span className="rounded bg-paper-goldbg px-1 font-mono text-[11px] text-paper-goldtext">
          {assetCount}
        </span>
      </button>

      <span
        className="hidden max-w-[200px] truncate text-xs text-paper-muted xl:inline"
        title={fileName}
      >
        {fileName}
      </span>

      <span className="flex shrink-0 items-center gap-1 rounded-lg border border-paper-border bg-paper-bg/50 px-1.5 py-0.5 focus-within:border-paper-gold">
        <input
          value={pageInput}
          onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ''))}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            const n = Number(pageInput);
            if (Number.isFinite(n) && n >= 1 && n <= numPages) {
              onJumpPage(n);
              setPageInput('');
            }
          }}
          placeholder={String(currentPage)}
          aria-label={t('reader.goToPage')}
          className="w-8 bg-transparent text-center font-mono text-xs text-paper-ink outline-none placeholder:text-paper-ink"
        />
        <span className="font-mono text-xs text-paper-muted">/ {numPages}</span>
      </span>

      <div className="flex shrink-0 items-center rounded-lg border border-paper-border bg-paper-card">
        <button
          type="button"
          onClick={() => onZoom(scale - 0.15)}
          aria-label={t('reader.zoomOut')}
          className="px-1.5 py-1 text-paper-muted hover:text-paper-ink"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onFitWidth}
          title={t('reader.fitWidth')}
          className="w-11 py-0.5 text-center font-mono text-xs text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          onClick={() => onZoom(scale + 0.15)}
          aria-label={t('reader.zoomIn')}
          className="px-1.5 py-1 text-paper-muted hover:text-paper-ink"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Primary Bilingual Translation Controls */}
      <div className="flex shrink-0 items-center gap-1 rounded-lg border border-paper-border bg-paper-bg/70 p-0.5 text-xs">
        <Languages className="ml-1.5 h-3.5 w-3.5 text-paper-gold" />
        {(
          [
            ['off', '原文'],
            ['overlay', '原位译文'],
            ['split', '右侧双语'],
          ] as Array<[TranslateViewMode, string]>
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={translateMode === mode}
            onClick={() => setTranslateMode(mode)}
            className={clsx(
              'rounded-md px-2 py-0.5 text-[11px] font-medium transition',
              translateMode === mode
                ? 'bg-paper-ink text-paper-card shadow-sm'
                : 'text-paper-muted hover:text-paper-ink',
            )}
          >
            {label}
          </button>
        ))}
        {translateMode !== 'off' && (
          <span className="flex items-center gap-1 px-1 font-mono text-[11px] text-paper-goldtext">
            {translating && <Loader2 className="h-3 w-3 animate-spin" />}
            {translatedPages}/{numPages}
          </span>
        )}
        <button
          type="button"
          onClick={onOpenTranslateSettings}
          title="翻译模型与并发设置"
          aria-label="翻译模型设置"
          className="rounded-md p-1 text-paper-muted hover:bg-paper-card hover:text-paper-ink"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>
      </div>

      <button
        type="button"
        onClick={onToggleSearch}
        title="搜索正文 (Ctrl+F)"
        aria-label={t('search.find')}
        className="rounded-md p-1.5 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
      >
        <Search className="h-4 w-4" />
      </button>

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onExportMarkdown}
          title="复制 Markdown 笔记（可直接发给 AI 做 PPT/总结）"
          className={toolBtn}
        >
          <span>复制笔记</span>
        </button>
        <button
          type="button"
          disabled={exporting}
          onClick={onExportZip}
          title="导出 Markdown + 高清裁图包 (.zip)"
          className={clsx(toolBtn, 'disabled:opacity-50')}
        >
          {exporting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          <span className="hidden lg:inline">AI 图文包</span>
        </button>

        <button
          type="button"
          onClick={() => setTheme(NEXT_THEME[theme])}
          title={`切换主题（当前：${theme}）`}
          className="rounded-md p-1.5 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
        >
          {theme === 'dark' ? (
            <Moon className="h-4 w-4" />
          ) : theme === 'sepia' ? (
            <BookOpenText className="h-4 w-4 text-paper-gold" />
          ) : (
            <Sun className="h-4 w-4" />
          )}
        </button>

        <LanguageToggle />

        <button
          type="button"
          aria-pressed={!dockCollapsed}
          onClick={toggleDockCollapsed}
          className={clsx(
            toolBtn,
            !dockCollapsed && 'border-paper-goldborder bg-paper-goldbg text-paper-goldtext',
          )}
          title="钉板 ( ] )"
        >
          <PanelRight className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">钉板</span>
          <span className="rounded bg-paper-goldbg px-1 font-mono text-[11px] text-paper-goldtext">
            {pinCount}
          </span>
        </button>
      </div>

      {isParsing && (
        <div className="absolute inset-x-0 bottom-0 h-[2px] bg-paper-goldsoft">
          <div
            className="h-full bg-paper-gold transition-all duration-200"
            style={{ width: `${parseProgress}%` }}
          />
        </div>
      )}
    </header>
  );
}
