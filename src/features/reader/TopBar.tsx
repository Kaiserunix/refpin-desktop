import { useState } from 'react';
import clsx from 'clsx';
import {
  Archive,
  BookOpenText,
  Command,
  Crop,
  Download,
  Image,
  Keyboard,
  Languages,
  Loader2,
  Minus,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  ScanLine,
  Search,
  Settings,
  Sun,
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
  onOpenCommandPalette: () => void;
  onOpenTranslateSettings: () => void;
  onOpenBackup: () => void;
  onOpenShortcuts: () => void;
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

const iconBtn =
  'rounded-md p-1.5 text-paper-muted transition hover:bg-paper-bg hover:text-paper-ink';

const activeIconBtn =
  'rounded-md bg-paper-goldbg p-1.5 text-paper-goldtext ring-1 ring-paper-goldborder transition';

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
  onOpenCommandPalette,
  onOpenTranslateSettings,
  onOpenBackup,
  onOpenShortcuts,
  onExportMarkdown,
  onExportZip,
  exporting,
}: TopBarProps) {
  const { t } = useI18n();
  const drawerOpen = useLayoutStore((s) => s.drawerOpen);
  const setDrawerOpen = useLayoutStore((s) => s.setDrawerOpen);
  const dockCollapsed = useLayoutStore((s) => s.dockCollapsed);
  const toggleDockCollapsed = useLayoutStore((s) => s.toggleDockCollapsed);
  const rightSidebarTab = useLayoutStore((s) => s.rightSidebarTab);
  const snipMode = useLayoutStore((s) => s.snipMode);
  const toggleSnipMode = useLayoutStore((s) => s.toggleSnipMode);

  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);
  const keepFigureColor = usePreferencesStore((s) => s.keepFigureColor);
  const setKeepFigureColor = usePreferencesStore((s) => s.setKeepFigureColor);
  const readingRulerEnabled = usePreferencesStore((s) => s.readingRulerEnabled);
  const setReadingRulerEnabled = usePreferencesStore((s) => s.setReadingRulerEnabled);
  const translateMode = usePreferencesStore((s) => s.translateViewMode);
  const setTranslateMode = usePreferencesStore((s) => s.setTranslateViewMode);
  const rubyTermMode = usePreferencesStore((s) => s.translateProfile.rubyTermMode ?? 'smart');
  const setRubyTermMode = usePreferencesStore((s) => s.setRubyTermMode);

  const [pageInput, setPageInput] = useState('');

  const themeLabel =
    theme === 'dark' ? t('theme.dark') : theme === 'sepia' ? t('theme.sepia') : t('theme.light');

  const rubyActive = rubyTermMode !== 'off';
  const rubyModeLabel =
    rubyTermMode === 'all'
      ? t('translate.rubyModeAll')
      : rubyTermMode === 'underline'
        ? t('translate.rubyModeUnderline')
        : rubyTermMode === 'smart'
          ? t('translate.rubyModeSmart11')
          : t('translate.rubyModeOff');

  const translateModes: Array<[TranslateViewMode, string]> = [
    ['off', t('translate.modeOff')],
    ['overlay', t('translate.modeOverlay')],
    ['reader', t('translate.modeReader')],
    ['split', t('translate.modeSplit')],
  ];

  const rightPanelLabel =
    rightSidebarTab === 'terms' ? t('dock.tabTerms') : t('dock.tabPins');
  const rightPanelTitle = `${t('dock.tabTerms')} / ${t('dock.tabPins')} · ${t('dock.toggle')}`;

  return (
    <header className="relative z-20 flex h-11 shrink-0 items-center gap-1.5 border-b border-paper-border/80 bg-paper-card/92 px-2.5 backdrop-blur-md">
      <button
        type="button"
        aria-pressed={drawerOpen}
        onClick={() => setDrawerOpen(!drawerOpen)}
        className={clsx(
          toolBtn,
          drawerOpen && 'border-paper-goldborder bg-paper-goldbg text-paper-goldtext',
        )}
        title={t('reader.toggleAssets')}
      >
        <PanelLeft className="h-3.5 w-3.5" />
        <span className="hidden lg:inline">{t('reader.assets')}</span>
        <span className="rounded bg-paper-goldbg px-1 font-mono text-[11px] text-paper-goldtext">
          {assetCount}
        </span>
      </button>

      <span
        className="hidden max-w-[180px] truncate text-xs text-paper-muted 2xl:inline"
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

      {translateMode !== 'reader' && (
        <div className="flex shrink-0 items-center rounded-lg border border-paper-border bg-paper-card">
          <button
            type="button"
            onClick={() => onZoom(scale - 0.15)}
            aria-label={t('reader.zoomOut')}
            title={t('reader.zoomOut')}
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
            title={t('reader.zoomIn')}
            className="px-1.5 py-1 text-paper-muted hover:text-paper-ink"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Primary 4-Mode Bilingual Translation Switcher */}
      <div
        className="flex shrink-0 items-center gap-0.5 rounded-full border border-paper-border bg-paper-bg/80 p-0.5 text-xs shadow-sm"
        title={t('translate.oneClickHint')}
      >
        <Languages className="ml-1.5 mr-0.5 h-3.5 w-3.5 shrink-0 text-paper-gold" />
        <div
          role="group"
          aria-label={t('translate.oneClick')}
          className="flex items-center gap-0.5"
        >
          {translateModes.map(([mode, label]) => {
            const active = translateMode === mode;
            return (
              <button
                key={mode}
                type="button"
                data-translate-mode={mode}
                aria-pressed={active}
                onClick={() => setTranslateMode(mode)}
                className={clsx(
                  'whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium transition',
                  active
                    ? 'bg-paper-ink text-paper-card shadow-sm'
                    : 'text-paper-muted hover:bg-paper-card/70 hover:text-paper-ink',
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
        {translateMode !== 'off' && (
          <>
            <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-paper-border" />
            <button
              type="button"
              aria-pressed={rubyActive}
              onClick={() => setRubyTermMode(rubyActive ? 'off' : 'smart')}
              title={`${t('topbar.rubyToggle')} (${rubyModeLabel})`}
              aria-label={t('topbar.rubyToggle')}
              className={clsx(
                'whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium transition',
                rubyActive
                  ? 'bg-paper-goldbg text-paper-goldtext ring-1 ring-paper-goldborder'
                  : 'text-paper-muted hover:bg-paper-card hover:text-paper-ink',
              )}
            >
              {t('topbar.rubyShort')}
            </button>
            <span className="flex items-center gap-1 px-1 font-mono text-[11px] text-paper-goldtext">
              {translating && <Loader2 className="h-3 w-3 animate-spin" />}
              {translatedPages}/{numPages}
            </span>
          </>
        )}
        <button
          type="button"
          onClick={onOpenTranslateSettings}
          title={t('translate.overlaySettings')}
          aria-label={t('translate.settings')}
          className="rounded-full p-1 text-paper-muted transition hover:bg-paper-card hover:text-paper-ink"
        >
          <Settings className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Compact Reader Tool Toggles */}
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={onToggleSearch}
          title={`${t('search.find')} (Ctrl+F)`}
          aria-label={t('search.find')}
          className={iconBtn}
        >
          <Search className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onOpenCommandPalette}
          title={`${t('palette.title')} (Ctrl+K)`}
          aria-label={t('palette.title')}
          className={iconBtn}
        >
          <Command className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-pressed={snipMode}
          onClick={toggleSnipMode}
          title={t('snip.shortcut')}
          aria-label={t('snip.tool')}
          className={snipMode ? activeIconBtn : iconBtn}
        >
          <Crop className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-pressed={readingRulerEnabled}
          onClick={() => setReadingRulerEnabled(!readingRulerEnabled)}
          title={t('ruler.toggle')}
          aria-label={t('ruler.toggle')}
          className={readingRulerEnabled ? activeIconBtn : iconBtn}
        >
          <ScanLine className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onExportMarkdown}
          title={t('palette.exportMarkdown')}
          className={toolBtn}
        >
          <span className="hidden xl:inline">{t('reader.copyNotesShort')}</span>
          <span className="xl:hidden">{t('notes.export')}</span>
        </button>
        <button
          type="button"
          disabled={exporting}
          onClick={onExportZip}
          title={t('palette.exportZip')}
          aria-label={t('palette.exportZip')}
          className={clsx(toolBtn, 'disabled:opacity-50')}
        >
          {exporting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Download className="h-3.5 w-3.5" />
          )}
          <span className="hidden lg:inline">{t('reader.exportZipPack')}</span>
        </button>

        <button
          type="button"
          onClick={() => setTheme(NEXT_THEME[theme])}
          title={t('theme.switchTitle', { theme: themeLabel })}
          aria-label={t('theme.choose')}
          className={iconBtn}
        >
          {theme === 'dark' ? (
            <Moon className="h-3.5 w-3.5" />
          ) : theme === 'sepia' ? (
            <BookOpenText className="h-3.5 w-3.5 text-paper-gold" />
          ) : (
            <Sun className="h-3.5 w-3.5" />
          )}
        </button>

        {theme !== 'light' && (
          <button
            type="button"
            aria-pressed={keepFigureColor}
            onClick={() => setKeepFigureColor(!keepFigureColor)}
            title={`${t('theme.keepFigureColorHint')} (G)`}
            aria-label={t('theme.keepFigureColor')}
            className={keepFigureColor ? activeIconBtn : iconBtn}
          >
            <Image className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={onOpenBackup}
          title={t('backup.title')}
          aria-label={t('backup.openButton')}
          className={iconBtn}
        >
          <Archive className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onOpenShortcuts}
          title={`${t('shortcuts.title')} (?)`}
          aria-label={t('shortcuts.title')}
          className={iconBtn}
        >
          <Keyboard className="h-3.5 w-3.5" />
        </button>

        <LanguageToggle />

        <button
          type="button"
          aria-pressed={!dockCollapsed}
          data-right-sidebar-tab={rightSidebarTab}
          onClick={toggleDockCollapsed}
          className={clsx(
            toolBtn,
            !dockCollapsed && 'border-paper-goldborder bg-paper-goldbg text-paper-goldtext',
          )}
          title={rightPanelTitle}
          aria-label={rightPanelTitle}
        >
          <PanelRight className="h-3.5 w-3.5" />
          <span className="hidden lg:inline">{rightPanelLabel}</span>
          {rightSidebarTab === 'terms' ? (
            <span
              aria-hidden="true"
              className={clsx(
                'h-1.5 w-1.5 rounded-full transition',
                !dockCollapsed ? 'bg-paper-gold' : 'bg-paper-muted/55',
              )}
            />
          ) : (
            <span className="rounded bg-paper-goldbg px-1 font-mono text-[11px] text-paper-goldtext">
              {pinCount}
            </span>
          )}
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
