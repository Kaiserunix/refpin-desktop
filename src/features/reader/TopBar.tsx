import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import clsx from 'clsx';
import { Loader2, Settings } from 'lucide-react';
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
  pipelinePhase?: 'idle' | 'terms' | 'streaming' | 'polishing' | 'done';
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
  onPauseTranslate?: () => void;
  onResumeTranslate?: () => void;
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
  'relative inline-flex shrink-0 items-center whitespace-nowrap py-0.5 transition-colors';

function hasOpenExternalPopover(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    if (document.querySelector('[popover]:popover-open')) return true;
  } catch {
    // Ignore unsupported :popover-open selector (e.g. jsdom)
  }
  if (document.querySelector('[data-shell-more-btn="true"][aria-expanded="true"]')) {
    return true;
  }
  const cardPop = document.querySelector<HTMLElement>('[data-card-popover="true"]');
  if (cardPop && cardPop.style.display === 'block') return true;
  return false;
}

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
  pipelinePhase = 'idle',
  translateError = null,
  canJumpBack = false,
  jumpBackPage = null,
  onJumpBack,
  onJumpPage,
  onZoom,
  onFitWidth,
  onChangeTranslateMode,
  onOpenTranslateSettings,
  onPauseTranslate,
  onResumeTranslate,
}: TopBarProps) {
  const { t } = useI18n();
  const drawerOpen = useLayoutStore((s) => s.drawerOpen);
  const setDrawerOpen = useLayoutStore((s) => s.setDrawerOpen);
  const snipMode = useLayoutStore((s) => s.snipMode);
  const toggleSnipMode = useLayoutStore((s) => s.toggleSnipMode);
  const readerSourceMode = useLayoutStore((s) => s.readerSourceMode);
  const setReaderSourceMode = useLayoutStore((s) => s.setReaderSourceMode);

  const translateMode = usePreferencesStore((s) => s.translateViewMode);
  const setTranslateMode = usePreferencesStore((s) => s.setTranslateViewMode);
  const rubyTermMode = usePreferencesStore((s) => s.translateProfile.rubyTermMode ?? 'smart');
  const setRubyTermMode = usePreferencesStore((s) => s.setRubyTermMode);

  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const scrollRowRef = useRef<HTMLDivElement>(null);

  // Direct-DOM scroll-edge fade cue when narrow split pane overflows (AGENTS.md Rule #1)
  const syncOverflowEdges = useCallback(() => {
    const el = scrollRowRef.current;
    if (!el) return;
    const overflowLeft = el.scrollLeft > 2;
    const overflowRight = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
    if (overflowLeft) el.dataset.overflowLeft = 'true';
    else delete el.dataset.overflowLeft;
    if (overflowRight) el.dataset.overflowRight = 'true';
    else delete el.dataset.overflowRight;
  }, []);

  useEffect(() => {
    const el = scrollRowRef.current;
    if (!el) return;
    syncOverflowEdges();
    const onScroll = () => syncOverflowEdges();
    el.addEventListener('scroll', onScroll, { passive: true });
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => syncOverflowEdges());
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, [syncOverflowEdges, translateMode, canJumpBack, translating, assetCount, readerSourceMode]);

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

  const showBottomHairline = translateMode === 'reader' || translateMode === 'split';

  return (
    <header
      data-paper-whisper-header="true"
      data-translate-error={translateError ? 'true' : undefined}
      className={clsx(
        'paper-whisper-header group/paper-header relative z-20 shrink-0 bg-paper-bg',
        showBottomHairline && 'h-10 border-b border-[var(--hairline)]',
      )}
    >
      <div
        ref={scrollRowRef}
        style={progressStyle}
        className={clsx(
          'paper-whisper-progress paper-whisper-scroll mx-auto flex w-full max-w-[656px] items-center justify-between overflow-x-auto text-paper-muted [scrollbar-width:none]',
          showBottomHairline ? 'h-full' : 'pb-2 pt-3',
        )}
      >
        {/* Left: Quiet Index Toggle + Inline Page Input + Hover-Revealed Zoom / Reader Toggle + Jump-Back */}
        <div className="paper-whisper-group flex shrink-0 items-center gap-2.5 whitespace-nowrap">
          <button
            type="button"
            data-paper-index-toggle="true"
            aria-pressed={drawerOpen}
            onClick={(e) => {
              setDrawerOpen(!drawerOpen);
              if (e.detail > 0) e.currentTarget.blur();
            }}
            title={t('reader.toggleAssets')}
            className={clsx(
              whisperModeBtn,
              drawerOpen ? 'font-medium text-paper-ink' : 'text-paper-muted hover:text-paper-ink',
            )}
          >
            <span>{t('stage.index')}</span>
            {assetCount > 0 && (
              <span className="ml-1 font-mono text-[10.5px] text-paper-muted">{assetCount}</span>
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
                  const externalPopoverOpen = hasOpenExternalPopover();
                  setPageDraft(null);
                  e.currentTarget.blur();
                  if (!externalPopoverOpen) {
                    e.preventDefault();
                  }
                }
              }}
              aria-label={t('reader.goToPage')}
              className="w-6 rounded bg-transparent px-0.5 py-0.5 text-center font-mono text-[11px] text-paper-ink transition-colors hover:bg-[var(--hover-wash)] focus:bg-[var(--hover-wash)] focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-paper-gold"
            />
            <span>/ {numPages}</span>
          </span>

          {translateMode === 'reader' ? (
            <>
              <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[var(--hairline-strong)]" />
              <div
                role="group"
                aria-label={t('translate.modeReader')}
                className="paper-whisper-group inline-flex shrink-0 items-center gap-2.5"
              >
                {(
                  [
                    ['translated', t('readerMode.translatedOnly')],
                    ['bilingual', t('readerMode.bilingual')],
                  ] as const
                ).map(([modeValue, label]) => {
                  const active = readerSourceMode === modeValue;
                  return (
                    <button
                      key={modeValue}
                      type="button"
                      data-reader-source-btn={modeValue}
                      aria-pressed={active}
                      onClick={(e) => {
                        setReaderSourceMode(modeValue);
                        if (e.detail > 0) e.currentTarget.blur();
                      }}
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
            </>
          ) : (
            <span
              data-pdf-zoom-whisper="true"
              aria-label={t('reader.fitWidth')}
              className="inline-flex shrink-0 items-center gap-0.5 font-mono text-[10.5px] opacity-0 transition-opacity duration-150 group-focus-within/paper-header:opacity-100 group-hover/paper-header:opacity-100"
            >
              <button
                type="button"
                onClick={(e) => {
                  onZoom(scale - 0.15);
                  if (e.detail > 0) e.currentTarget.blur();
                }}
                aria-label={t('reader.zoomOut')}
                title={t('reader.zoomOut')}
                className="whitespace-nowrap rounded px-1 py-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                −
              </button>
              <button
                type="button"
                onClick={(e) => {
                  onFitWidth();
                  if (e.detail > 0) e.currentTarget.blur();
                }}
                title={t('reader.fitWidth')}
                className="whitespace-nowrap rounded px-1 py-0.5 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                {Math.round(scale * 100)}%
              </button>
              <button
                type="button"
                onClick={(e) => {
                  onZoom(scale + 0.15);
                  if (e.detail > 0) e.currentTarget.blur();
                }}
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
              onClick={(e) => {
                onJumpBack();
                if (e.detail > 0) e.currentTarget.blur();
              }}
              title={t('stage.jumpBackHint')}
              aria-label={
                jumpBackPage ? t('stage.jumpBack', { page: jumpBackPage }) : t('reader.backToLine')
              }
              className="inline-flex shrink-0 items-center whitespace-nowrap font-medium text-paper-goldtext transition-colors hover:underline"
            >
              {jumpBackPage ? (
                <>
                  <span className="paper-whisper-jump-full">
                    {t('stage.jumpBack', { page: jumpBackPage })}
                  </span>
                  <span className="paper-whisper-jump-compact" aria-hidden="true">
                    ← p.{jumpBackPage}
                  </span>
                </>
              ) : (
                t('reader.backToLine')
              )}
            </button>
          )}
        </div>

        {/* Right: Pure-Text Reading Mode Switch + Subtle Dot + Ruby + Active Progress + Snip / Settings */}
        <div className="paper-whisper-group flex shrink-0 items-center gap-2.5 whitespace-nowrap">
          <div
            role="group"
            aria-label={t('stage.readingModeGroup')}
            className="paper-whisper-group inline-flex items-center gap-2.5"
          >
            {translateModes.map(([mode, label]) => {
              const active = translateMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  data-translate-mode={mode}
                  aria-pressed={active}
                  onClick={(e) => {
                    handleSelectTranslateMode(mode);
                    if (e.detail > 0) e.currentTarget.blur();
                  }}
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
            onClick={(e) => {
              setRubyTermMode(NEXT_RUBY_MODE[rubyTermMode]);
              if (e.detail > 0) e.currentTarget.blur();
            }}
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

          {translating ? (
            onPauseTranslate ? (
              <button
                type="button"
                data-translate-progress="true"
                data-pipeline-phase={pipelinePhase}
                onClick={(e) => {
                  onPauseTranslate();
                  if (e.detail > 0) e.currentTarget.blur();
                }}
                title={`${t('translate.done', { done: translatedPages, total: numPages })} · ${t('translate.pauseHint')}`}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 font-mono text-[10.5px] text-paper-goldtext transition-colors hover:bg-[var(--hover-wash)]"
              >
                <Loader2 className="h-2.5 w-2.5 animate-spin text-paper-gold" />
                <span>
                  {pipelinePhase === 'terms'
                    ? t('translate.phaseTerms')
                    : pipelinePhase === 'polishing'
                      ? t('translate.phasePolishing')
                      : pipelinePhase === 'streaming'
                        ? `${t('translate.phaseStreaming')} ${translatedPages}/${numPages}`
                        : `${translatedPages}/${numPages}`}
                </span>
              </button>
            ) : (
              <span
                data-translate-progress="true"
                data-pipeline-phase={pipelinePhase}
                title={t('translate.done', { done: translatedPages, total: numPages })}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[10.5px] text-paper-goldtext"
              >
                <Loader2 className="h-2.5 w-2.5 animate-spin text-paper-gold" />
                <span>
                  {pipelinePhase === 'terms'
                    ? t('translate.phaseTerms')
                    : pipelinePhase === 'polishing'
                      ? t('translate.phasePolishing')
                      : pipelinePhase === 'streaming'
                        ? `${t('translate.phaseStreaming')} ${translatedPages}/${numPages}`
                        : `${translatedPages}/${numPages}`}
                </span>
              </span>
            )
          ) : translateError && translateMode !== 'off' ? (
            <button
              type="button"
              data-translate-error-chip="true"
              onClick={(e) => {
                if (onResumeTranslate) onResumeTranslate();
                else onOpenTranslateSettings?.();
                if (e.detail > 0) e.currentTarget.blur();
              }}
              title={`${translateError} · ${t('translate.errorRetry')}`}
              className="inline-flex max-w-[140px] shrink-0 items-center gap-1 truncate rounded border border-[var(--amber-line)] bg-[var(--amber-soft)] px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-paper-goldtext transition-colors hover:border-paper-gold"
            >
              <span className="truncate">{t('translate.blockError')}</span>
            </button>
          ) : (
            translateMode !== 'off' &&
            onResumeTranslate &&
            numPages > 0 &&
            translatedPages < numPages && (
              <button
                type="button"
                data-translate-resume-btn="true"
                onClick={(e) => {
                  onResumeTranslate();
                  if (e.detail > 0) e.currentTarget.blur();
                }}
                title={t('translate.resumeHint')}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 font-mono text-[10.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <span>{translatedPages}/{numPages}</span>
              </button>
            )
          )}

          {translateMode !== 'reader' ? (
            <button
              type="button"
              data-snip-toggle="true"
              aria-pressed={snipMode}
              onClick={(e) => {
                toggleSnipMode();
                if (e.detail > 0) e.currentTarget.blur();
              }}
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
          ) : (
            onOpenTranslateSettings && (
              <button
                type="button"
                data-reader-settings-btn="true"
                onClick={onOpenTranslateSettings}
                title={t('translate.overlaySettings')}
                aria-label={t('translate.overlaySettings')}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <Settings className="h-3 w-3" />
              </button>
            )
          )}
        </div>
      </div>
    </header>
  );
}
