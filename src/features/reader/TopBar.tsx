import { useState, type CSSProperties } from 'react';
import clsx from 'clsx';
import { Loader2 } from 'lucide-react';
import type { RubyTermMode, TranslateViewMode } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { useLayoutStore } from '../../state/layoutStore';
import { usePreferencesStore } from '../../state/preferencesStore';

export interface TopBarProps {
  fileName?: string;
  numPages: number;
  currentPage: number;
  scale: number;
  isParsing?: boolean;
  parseProgress?: number;
  assetCount?: number;
  pinCount?: number;
  translating?: boolean;
  translatedPages?: number;
  translateError?: string | null;
  canJumpBack?: boolean;
  jumpBackPage?: number | null;
  onJumpBack?: () => void;
  onJumpPage: (page: number) => void;
  onZoom: (nextScale: number) => void;
  onFitWidth: () => void;
  onChangeTranslateMode?: (mode: TranslateViewMode) => void;
  onToggleSearch?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenTranslateSettings?: () => void;
  onOpenBackup?: () => void;
  onOpenShortcuts?: () => void;
  onExportMarkdown?: () => void;
  onExportZip?: () => void;
  exporting?: boolean;
}

const NEXT_RUBY_MODE: Record<RubyTermMode, RubyTermMode> = {
  smart: 'underline',
  underline: 'all',
  all: 'off',
  off: 'smart',
};

const whisperModeBtn =
  'relative inline-flex shrink-0 items-center whitespace-nowrap py-0.5 text-[11.5px] transition-colors';

function ActiveMicroDot() {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute -bottom-[3px] left-1/2 h-[3px] w-[3px] -translate-x-1/2 rounded-full bg-paper-gold"
    />
  );
}

export function TopBar({
  numPages,
  currentPage,
  scale,
  assetCount = 0,
  translating = false,
  translatedPages = 0,
  translateError = null,
  canJumpBack = false,
  jumpBackPage = null,
  onJumpBack,
  onJumpPage,
  onZoom,
  onFitWidth,
  onChangeTranslateMode,
}: TopBarProps) {
  const { t } = useI18n();
  const drawerOpen = useLayoutStore((s) => s.drawerOpen);
  const setDrawerOpen = useLayoutStore((s) => s.setDrawerOpen);
  const snipMode = useLayoutStore((s) => s.snipMode);
  const toggleSnipMode = useLayoutStore((s) => s.toggleSnipMode);

  const translateMode = usePreferencesStore((s) => s.translateViewMode);
  const setTranslateMode = usePreferencesStore((s) => s.setTranslateViewMode);
  const rubyTermMode = usePreferencesStore((s) => s.translateProfile.rubyTermMode ?? 'smart');
  const setRubyTermMode = usePreferencesStore((s) => s.setRubyTermMode);

  const [pageDraft, setPageDraft] = useState<string | null>(null);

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
    ['off', t('stage.modeOriginal')],
    ['overlay', t('stage.modeOverlay')],
    ['reader', t('stage.modeReader')],
    ['split', t('stage.modeSplit')],
  ];

  const handleSelectTranslateMode = (mode: TranslateViewMode) => {
    if (onChangeTranslateMode) {
      onChangeTranslateMode(mode);
    } else {
      setTranslateMode(mode);
    }
  };

  const commitPageDraft = (raw: string) => {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 1 && n <= numPages && n !== currentPage) {
      onJumpPage(n);
    }
    setPageDraft(null);
  };

  const showHairlineProgress = translating || Boolean(translateError);
  const progressPct = translating
    ? numPages > 0
      ? Math.min(100, Math.max(8, Math.round((translatedPages / numPages) * 100)))
      : 20
    : translateError
      ? 100
      : 0;

  const progressStyle = {
    '--trans-pct': `${progressPct}%`,
    '--trans-active': showHairlineProgress ? 1 : 0,
  } as CSSProperties;

  return (
    <header
      data-paper-whisper-header="true"
      data-translate-error={translateError ? 'true' : undefined}
      className="group/paper-header relative z-20 shrink-0 bg-paper-bg"
    >
      <div
        style={progressStyle}
        className="paper-whisper-progress mx-auto flex w-full max-w-[656px] items-center justify-between gap-2 overflow-x-auto px-4 pb-2 pt-3 text-[11.5px] text-paper-muted [scrollbar-width:none] sm:px-6"
      >
        {/* Left: Quiet Index Toggle + Inline Page Input + Hover-Revealed Zoom + Jump-Back */}
        <div className="flex shrink-0 items-center gap-2.5 whitespace-nowrap">
          <button
            type="button"
            data-paper-index-toggle="true"
            aria-pressed={drawerOpen}
            onClick={() => setDrawerOpen(!drawerOpen)}
            title={t('reader.toggleAssets')}
            className={clsx(
              whisperModeBtn,
              drawerOpen ? 'font-medium text-paper-ink' : 'text-paper-muted hover:text-paper-ink',
            )}
          >
            <span>{t('stage.index')}</span>
            {assetCount > 0 && (
              <span className="ml-1 font-mono text-[10.5px] opacity-60">{assetCount}</span>
            )}
            {drawerOpen && <ActiveMicroDot />}
          </button>

          <span className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[11px] text-paper-muted">
            <input
              type="text"
              inputMode="numeric"
              value={pageDraft ?? String(currentPage)}
              onFocus={(e) => {
                setPageDraft(String(currentPage));
                e.currentTarget.select();
              }}
              onChange={(e) => setPageDraft(e.target.value.replace(/[^\d]/g, ''))}
              onBlur={() => {
                if (pageDraft !== null) commitPageDraft(pageDraft);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitPageDraft(pageDraft ?? '');
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setPageDraft(null);
                  e.currentTarget.blur();
                }
              }}
              aria-label={t('reader.goToPage')}
              className="w-6 rounded bg-transparent px-0.5 py-0.5 text-center font-mono text-[11px] text-paper-ink outline-none transition-colors hover:bg-[var(--hover-wash)] focus:bg-[var(--hover-wash)]"
            />
            <span>/ {numPages}</span>
          </span>

          {translateMode !== 'reader' && (
            <span
              data-pdf-zoom-whisper="true"
              aria-label={t('reader.fitWidth')}
              className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[10.5px] opacity-0 transition-opacity duration-150 group-focus-within/paper-header:opacity-100 group-hover/paper-header:opacity-100"
            >
              <button
                type="button"
                onClick={() => onZoom(scale - 0.15)}
                aria-label={t('reader.zoomOut')}
                title={t('reader.zoomOut')}
                className="whitespace-nowrap rounded px-1 py-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                −
              </button>
              <button
                type="button"
                onClick={onFitWidth}
                title={t('reader.fitWidth')}
                className="whitespace-nowrap rounded px-1 py-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                {Math.round(scale * 100)}%
              </button>
              <button
                type="button"
                onClick={() => onZoom(scale + 0.15)}
                aria-label={t('reader.zoomIn')}
                title={t('reader.zoomIn')}
                className="whitespace-nowrap rounded px-1 py-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                +
              </button>
            </span>
          )}

          {canJumpBack && onJumpBack && (
            <button
              type="button"
              data-jump-back-btn="true"
              onClick={onJumpBack}
              title={t('stage.jumpBackHint')}
              className="inline-flex shrink-0 items-center whitespace-nowrap text-[11px] font-medium text-paper-gold transition-colors hover:underline"
            >
              {jumpBackPage ? t('stage.jumpBack', { page: jumpBackPage }) : t('reader.backToLine')}
            </button>
          )}
        </div>

        {/* Right: Pure-Text Reading Mode Switch + Subtle Dot + Ruby + Active Progress + Snip */}
        <div className="flex shrink-0 items-center gap-2.5 whitespace-nowrap">
          <div
            role="group"
            aria-label={t('stage.readingModeGroup')}
            className="inline-flex items-center gap-2.5"
          >
            {translateModes.map(([mode, label]) => {
              const active = translateMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  data-translate-mode={mode}
                  aria-pressed={active}
                  onClick={() => handleSelectTranslateMode(mode)}
                  className={clsx(
                    whisperModeBtn,
                    active
                      ? 'font-medium text-paper-ink'
                      : 'text-paper-muted hover:text-paper-ink',
                  )}
                >
                  <span>{label}</span>
                  {active && <ActiveMicroDot />}
                </button>
              );
            })}
          </div>

          <span aria-hidden="true" className="select-none text-[var(--paper-faint)]">
            ·
          </span>

          <button
            type="button"
            data-ruby-mode={rubyTermMode}
            aria-pressed={rubyActive}
            onClick={() => setRubyTermMode(NEXT_RUBY_MODE[rubyTermMode])}
            title={`${t('topbar.rubyToggle')} (${rubyModeLabel})`}
            aria-label={t('topbar.rubyToggle')}
            className={clsx(
              whisperModeBtn,
              rubyActive
                ? 'font-medium text-paper-ink'
                : 'text-paper-muted hover:text-paper-ink',
            )}
          >
            <span>{t('stage.ruby')}</span>
            {rubyActive && <ActiveMicroDot />}
          </button>

          {translating && (
            <span
              data-translate-progress="true"
              title={t('translate.done', { done: translatedPages, total: numPages })}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[10.5px] text-paper-goldtext"
            >
              <Loader2 className="h-2.5 w-2.5 animate-spin text-paper-gold" />
              <span>
                {translatedPages}/{numPages}
              </span>
            </span>
          )}

          {translateMode !== 'reader' && (
            <button
              type="button"
              data-snip-toggle="true"
              aria-pressed={snipMode}
              onClick={toggleSnipMode}
              title={t('snip.shortcut')}
              aria-label={t('snip.tool')}
              className={clsx(
                whisperModeBtn,
                snipMode
                  ? 'font-medium text-paper-ink'
                  : 'text-paper-muted hover:text-paper-ink',
              )}
            >
              <span>{t('stage.snip')}</span>
              {snipMode && <ActiveMicroDot />}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
