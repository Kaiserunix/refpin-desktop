import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import {
  ArrowRight,
  Database,
  FileText,
  FolderOpen,
  Globe,
  Loader2,
  Pin,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import { useI18n } from '../../i18n';
import { SAMPLES } from '../../config/samples';
import type { FullTextSearchHit, RecentPaperRecord, Theme } from '../../domain/desktop';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { normalizePaperUrlInput } from '../../services/paperSession';
import { usePreferencesStore } from '../../state/preferencesStore';
import { ftsSourceLabelKey, renderFtsSnippet } from '../../ui/FtsSnippet';
import { RefPinGhostPaper, RefPinLogoMark, type RefPinLogoState } from './RefPinLogoMark';

interface LandingViewProps {
  recent: RecentPaperRecord[];
  onPickLocal: () => void;
  onDropFile: (file: File) => void;
  onDropPaths?: (paths: string[]) => void;
  onOpenSample: (sampleId: string) => void;
  onOpenRecent: (record: RecentPaperRecord) => void;
  onOpenLibraryHit?: (hit: FullTextSearchHit) => void;
  onDeleteRecent: (paperHash: string) => void;
  onOpenRemote: (urlOrArxiv: string) => Promise<unknown>;
  onOpenTranslateSettings: () => void;
  onOpenBackup: () => void;
  onOpenShortcuts?: () => void;
  /** DEV-only visual harness hook for deterministic screenshot verification */
  demoState?: RefPinLogoState | null;
}

const THEME_IDS: Theme[] = ['light', 'sepia', 'dark'];

function basenameFromPath(rawPath: string): string {
  const parts = rawPath.split(/[/\\]/);
  return parts[parts.length - 1] || rawPath;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function LandingView({
  recent,
  onPickLocal,
  onDropFile,
  onDropPaths,
  onOpenSample,
  onOpenRecent,
  onOpenLibraryHit,
  onDeleteRecent,
  onOpenRemote,
  onOpenTranslateSettings,
  onOpenBackup,
  onOpenShortcuts,
  demoState = null,
}: LandingViewProps) {
  const { locale, setLocale, t } = useI18n();
  const theme = usePreferencesStore((s) => s.theme);
  const setTheme = usePreferencesStore((s) => s.setTheme);

  const [logoState, setLogoState] = useState<RefPinLogoState>(demoState ?? 'empty');
  const [ghostVisible, setGhostVisible] = useState<boolean>(demoState === 'hovering');
  const [ghostLabel, setGhostLabel] = useState<string | undefined>(
    demoState === 'hovering' ? 'attention.pdf' : undefined,
  );
  const [remoteInput, setRemoteInput] = useState('');
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [openingRemote, setOpeningRemote] = useState(false);
  const [libraryHits, setLibraryHits] = useState<FullTextSearchHit[]>([]);
  const [searchingLibrary, setSearchingLibrary] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const spotlightInputRef = useRef<HTMLInputElement>(null);
  const logoSvgRef = useRef<SVGSVGElement>(null);
  const slotRef = useRef<SVGRectElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);

  // High-frequency pointer/drag tracking kept strictly in refs (AGENTS.md Rule #1: zero React re-renders)
  const dragDepthRef = useRef(0);
  const isFlyingRef = useRef(false);
  const pointerPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const ghostPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);
  const enterTimerRef = useRef<number | null>(null);
  const openTimerRef = useRef<number | null>(null);

  const themeLabels: Record<Theme, string> = {
    light: t('theme.light'),
    sepia: t('theme.sepia'),
    dark: t('theme.dark'),
  };

  // Sync optional DEV demoState for visual verification
  useEffect(() => {
    if (!demoState) return;
    setLogoState(demoState);
    if (demoState === 'hovering') {
      setGhostVisible(true);
      setGhostLabel('attention.pdf');
      const placeDemoGhost = () => {
        const slotRect = slotRef.current?.getBoundingClientRect();
        const gx = slotRect ? slotRect.right + 128 : window.innerWidth * 0.66;
        const gy = slotRect ? slotRect.top - 42 : window.innerHeight * 0.28;
        if (ghostRef.current) {
          ghostRef.current.style.transform = `translate3d(${gx.toFixed(1)}px, ${gy.toFixed(1)}px, 0) translate(-50%, -50%) rotate(9deg)`;
          ghostRef.current.style.opacity = '1';
        }
        logoSvgRef.current?.style.setProperty('--logo-proximity', '0.72');
      };
      const id = window.requestAnimationFrame(placeDemoGhost);
      return () => window.cancelAnimationFrame(id);
    }
    setGhostVisible(false);
    logoSvgRef.current?.style.setProperty('--logo-proximity', demoState === 'entering' ? '1' : '0');
  }, [demoState]);

  const stopGhostLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const clearFlightTimers = useCallback(() => {
    if (enterTimerRef.current !== null) {
      window.clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopGhostLoop();
      clearFlightTimers();
    };
  }, [stopGhostLoop, clearFlightTimers]);

  const updateLogoProximity = useCallback((clientX: number, clientY: number) => {
    const slotRect = slotRef.current?.getBoundingClientRect();
    if (!slotRect || !logoSvgRef.current) return;
    const cx = slotRect.left + slotRect.width / 2;
    const cy = slotRect.top + slotRect.height / 2;
    const dist = Math.hypot(clientX - cx, clientY - cy);
    const proximity = Math.max(0, Math.min(1, 1 - dist / 360));
    logoSvgRef.current.style.setProperty('--logo-proximity', proximity.toFixed(3));
  }, []);

  const startGhostTracking = useCallback(
    (initialX: number, initialY: number, label?: string) => {
      pointerPosRef.current = { x: initialX, y: initialY };
      if (!ghostVisible) {
        ghostPosRef.current = { x: initialX, y: initialY };
        setGhostVisible(true);
      }
      if (label) setGhostLabel(label);
      setLogoState('hovering');
      updateLogoProximity(initialX, initialY);

      if (rafRef.current !== null) return;
      const tick = () => {
        if (isFlyingRef.current) {
          rafRef.current = null;
          return;
        }
        const target = pointerPosRef.current;
        const cur = ghostPosRef.current;
        const dx = target.x - cur.x;
        const dy = target.y - cur.y;
        cur.x += dx * 0.28;
        cur.y += dy * 0.28;
        const tilt = Math.max(-15, Math.min(15, dx * 0.35));
        const el = ghostRef.current;
        if (el) {
          el.style.transform = `translate3d(${cur.x.toFixed(1)}px, ${cur.y.toFixed(1)}px, 0) translate(-50%, -50%) rotate(${tilt.toFixed(2)}deg)`;
          el.style.opacity = '1';
        }
        updateLogoProximity(cur.x, cur.y);
        rafRef.current = window.requestAnimationFrame(tick);
      };
      rafRef.current = window.requestAnimationFrame(tick);
    },
    [ghostVisible, updateLogoProximity],
  );

  const cancelDragState = useCallback(() => {
    if (isFlyingRef.current) return;
    dragDepthRef.current = 0;
    stopGhostLoop();
    setGhostVisible(false);
    setGhostLabel(undefined);
    setLogoState('empty');
    logoSvgRef.current?.style.setProperty('--logo-proximity', '0');
  }, [stopGhostLoop]);

  /**
   * Launches the cursor-following ghost paper along a curved parabolic trajectory
   * from wherever the user released the mouse (even far outside R) straight into
   * Logo D's hollow center slot, lights up the 3 golden lines + pin orb, and invokes `onCommit`.
   */
  const launchFlyInAndOpen = useCallback(
    (dropX: number, dropY: number, label: string | undefined, onCommit: () => void) => {
      clearFlightTimers();
      stopGhostLoop();
      dragDepthRef.current = 0;

      if (prefersReducedMotion()) {
        setGhostVisible(false);
        setLogoState('entering');
        onCommit();
        return;
      }

      isFlyingRef.current = true;
      if (label) setGhostLabel(label);
      setGhostVisible(true);

      const slotRect = slotRef.current?.getBoundingClientRect();
      const targetX = slotRect ? slotRect.left + slotRect.width / 2 : window.innerWidth / 2;
      const targetY = slotRect ? slotRect.top + slotRect.height / 2 : window.innerHeight * 0.38;

      const startX = Number.isFinite(dropX) && dropX > 0 ? dropX : ghostPosRef.current.x || targetX + 120;
      const startY = Number.isFinite(dropY) && dropY > 0 ? dropY : ghostPosRef.current.y || targetY - 80;
      const dist = Math.hypot(targetX - startX, targetY - startY);
      const lift = Math.min(96, Math.max(24, dist * 0.28));
      const midX = (startX + targetX) / 2;
      const midY = Math.min(startY, targetY) - lift;
      const startTilt = startX >= targetX ? 11 : -11;

      window.requestAnimationFrame(() => {
        const ghostEl = ghostRef.current;
        if (ghostEl && typeof ghostEl.animate === 'function') {
          ghostEl.animate(
            [
              {
                transform: `translate3d(${startX.toFixed(1)}px, ${startY.toFixed(1)}px, 0) translate(-50%, -50%) rotate(${startTilt}deg) scale(1)`,
                opacity: 1,
                offset: 0,
              },
              {
                transform: `translate3d(${midX.toFixed(1)}px, ${midY.toFixed(1)}px, 0) translate(-50%, -50%) rotate(${(startTilt * 0.35).toFixed(1)}deg) scale(0.94)`,
                opacity: 0.98,
                offset: 0.45,
              },
              {
                transform: `translate3d(${targetX.toFixed(1)}px, ${targetY.toFixed(1)}px, 0) translate(-50%, -50%) rotate(0deg) scale(0.76)`,
                opacity: 0,
                offset: 1,
              },
            ],
            {
              duration: 360,
              easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
              fill: 'forwards',
            },
          );
        }
      });

      // As paper arrives in R's hollow core, ignite the 3 prose lines & lock the gold pin
      enterTimerRef.current = window.setTimeout(() => {
        setLogoState('entering');
        setGhostVisible(false);
        logoSvgRef.current?.style.setProperty('--logo-proximity', '1');
      }, 240);

      // Open the PDF smoothly as lock-in finishes (stays fast & snappy: 460ms total)
      openTimerRef.current = window.setTimeout(() => {
        isFlyingRef.current = false;
        onCommit();
      }, 460);
    },
    [clearFlightTimers, stopGhostLoop],
  );

  // Subscribe to Tauri v2 native window drag-drop (gives exact cursor position + real disk paths)
  useEffect(() => {
    if (demoState) return;
    let active = true;
    let unlisten: (() => void) | undefined;

    void (async () => {
      unlisten = await desktopAdapter.subscribeWindowDragDrop((event) => {
        if (!active) return;
        if (event.type === 'enter' || event.type === 'over') {
          const pdfPaths = (event.paths ?? []).filter((p) => /\.pdf$/i.test(p));
          const label = pdfPaths[0] ? basenameFromPath(pdfPaths[0]) : undefined;
          const x = event.position?.x ?? pointerPosRef.current.x ?? window.innerWidth / 2;
          const y = event.position?.y ?? pointerPosRef.current.y ?? window.innerHeight * 0.35;
          startGhostTracking(x, y, label);
          return;
        }
        if (event.type === 'drop') {
          const pdfPaths = (event.paths ?? []).filter((p) => /\.pdf$/i.test(p));
          if (pdfPaths.length === 0) {
            cancelDragState();
            return;
          }
          const x = event.position?.x ?? ghostPosRef.current.x;
          const y = event.position?.y ?? ghostPosRef.current.y;
          launchFlyInAndOpen(x, y, basenameFromPath(pdfPaths[0]), () => {
            if (onDropPaths) {
              onDropPaths(pdfPaths);
            }
          });
          return;
        }
        cancelDragState();
      });
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, [demoState, startGhostTracking, cancelDragState, launchFlyInAndOpen, onDropPaths]);

  // HTML5 drag-drop fallback (Web Dev Preview & browser testing)
  const handleHtmlDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current += 1;
    const item = e.dataTransfer.items?.[0];
    const label = item?.kind === 'file' ? undefined : undefined;
    startGhostTracking(e.clientX, e.clientY, label);
  };

  const handleHtmlDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    pointerPosRef.current = { x: e.clientX, y: e.clientY };
    if (logoState !== 'hovering' && !isFlyingRef.current) {
      startGhostTracking(e.clientX, e.clientY);
    }
  };

  const handleHtmlDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      cancelDragState();
    }
  };

  const handleHtmlDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    // In Tauri desktop runtime, native onDragDropEvent already handles real file paths
    if (desktopAdapter.isDesktop() && onDropPaths) return;
    const file = Array.from(e.dataTransfer.files ?? []).find((f) => /\.pdf$/i.test(f.name)) ?? e.dataTransfer.files?.[0];
    if (!file) {
      cancelDragState();
      return;
    }
    launchFlyInAndOpen(e.clientX, e.clientY, file.name, () => onDropFile(file));
  };

  // Subtle 3D optical glass tilt on pointer move over hero area (zero React re-renders)
  const handleHeroPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (prefersReducedMotion() || !logoSvgRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
    logoSvgRef.current.style.transform = `perspective(720px) rotateY(${(nx * 6).toFixed(2)}deg) rotateX(${(-ny * 5).toFixed(2)}deg)`;
  };

  const handleHeroPointerLeave = () => {
    if (logoSvgRef.current) {
      logoSvgRef.current.style.transform = '';
    }
  };

  const isUrlOrArxivInput = Boolean(normalizePaperUrlInput(remoteInput));

  // Focus the dual-purpose Spotlight input when Ctrl+K is pressed on Home
  useEffect(() => {
    const onFocusSpotlight = () => {
      spotlightInputRef.current?.focus();
      spotlightInputRef.current?.select();
    };
    window.addEventListener('refpin:focus-landing-search', onFocusSpotlight);
    return () => window.removeEventListener('refpin:focus-landing-search', onFocusSpotlight);
  }, []);

  // Debounced cross-paper FTS5 search whenever non-URL text is typed into the Spotlight pill
  useEffect(() => {
    const trimmed = remoteInput.trim();
    if (!trimmed || isUrlOrArxivInput) {
      setLibraryHits([]);
      setSearchingLibrary(false);
      return;
    }
    let cancelled = false;
    setSearchingLibrary(true);
    const timer = window.setTimeout(() => {
      void desktopAdapter
        .searchLibrary(trimmed, 10)
        .then((hits) => {
          if (!cancelled) {
            setLibraryHits(hits);
            setSearchingLibrary(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setLibraryHits([]);
            setSearchingLibrary(false);
          }
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [remoteInput, isUrlOrArxivInput]);

  const handleRemoteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = remoteInput.trim();
    if (!trimmed || openingRemote) return;
    if (!isUrlOrArxivInput) {
      if (libraryHits.length > 0 && onOpenLibraryHit) {
        onOpenLibraryHit(libraryHits[0]);
      }
      return;
    }
    setRemoteError(null);
    setOpeningRemote(true);
    setLogoState('entering');
    try {
      await onOpenRemote(remoteInput);
      setRemoteInput('');
    } catch (err) {
      setLogoState('empty');
      setRemoteError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningRemote(false);
    }
  };

  const promptCopy =
    logoState === 'hovering'
      ? t('landing.heroDragPrompt')
      : logoState === 'entering'
        ? t('landing.heroEntering')
        : t('landing.heroPrompt');

  return (
    <div
      ref={rootRef}
      data-drag-state={logoState}
      onDragEnter={handleHtmlDragEnter}
      onDragOver={handleHtmlDragOver}
      onDragLeave={handleHtmlDragLeave}
      onDrop={handleHtmlDrop}
      className="refpin-landing-canvas relative flex h-full flex-col overflow-y-auto bg-paper-bg"
    >
      {/* Floating cursor-following glowing paper (positioned strictly via transform in rAF/WAAPI) */}
      <div
        ref={ghostRef}
        aria-hidden="true"
        data-ghost-paper={ghostVisible ? 'visible' : 'hidden'}
        className={clsx(
          'pointer-events-none fixed left-0 top-0 z-50 will-change-transform',
          ghostVisible ? 'opacity-100' : 'opacity-0',
        )}
      >
        <RefPinGhostPaper label={ghostLabel} />
      </div>

      {/* Whisper-light top-right utility row aligned flush with the 40px top shell axis */}
      <header className="flex h-10 w-full shrink-0 items-center justify-end gap-3 px-3.5 text-[11.5px] text-paper-muted">
        <div
          role="group"
          aria-label={t('theme.choose')}
          className="inline-flex items-center gap-2.5"
        >
          {THEME_IDS.map((id) => {
            const active = theme === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                onClick={() => setTheme(id)}
                className={clsx(
                  'relative whitespace-nowrap px-0.5 py-1 text-[11.5px] transition-colors',
                  active
                    ? 'font-medium text-paper-ink'
                    : 'text-paper-muted hover:text-paper-ink',
                )}
              >
                <span>{themeLabels[id]}</span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-[16%] bottom-0 h-[1.5px] rounded-full bg-paper-gold"
                  />
                )}
              </button>
            );
          })}
        </div>

        <span aria-hidden="true" className="h-3 w-px bg-[var(--hairline-strong)]" />

        <button
          type="button"
          aria-label={t('language.switch')}
          title={t('language.switch')}
          onClick={() => setLocale(locale === 'en' ? 'zh-CN' : 'en')}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] px-1.5 py-1 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
        >
          <span lang="en" className={locale === 'en' ? 'font-medium text-paper-ink' : ''}>
            EN
          </span>
          <span aria-hidden="true" className="text-[var(--paper-faint)]">
            /
          </span>
          <span lang="zh-CN" className={locale === 'zh-CN' ? 'font-medium text-paper-ink' : ''}>
            中文
          </span>
        </button>

        <span aria-hidden="true" className="h-3 w-px bg-[var(--hairline-strong)]" />

        <div className="inline-flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenBackup}
            title={t('backup.title')}
            className="whitespace-nowrap rounded-[6px] px-1.5 py-1 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            {t('backup.openButton')}
          </button>
          {onOpenShortcuts && (
            <button
              type="button"
              onClick={onOpenShortcuts}
              title={`${t('shortcuts.title')} (?)`}
              aria-label={t('shortcuts.title')}
              className="whitespace-nowrap rounded-[6px] px-1.5 py-1 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              {t('shortcuts.title')}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenTranslateSettings}
            title={t('settings.dialogTitle')}
            className="whitespace-nowrap rounded-[6px] px-1.5 py-1 text-[11.5px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
          >
            {t('settings.menu')}
          </button>
        </div>
      </header>

      {/* Main Centered Frameless Stage */}
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-6 pb-10 pt-4">
        {/* Pure Animated Hollow Glass R Logo D — zero box, zero dashed border */}
        <button
          type="button"
          onClick={onPickLocal}
          onPointerMove={handleHeroPointerMove}
          onPointerLeave={handleHeroPointerLeave}
          aria-label={t('landing.heroPrompt')}
          className="group relative flex flex-col items-center rounded-3xl px-10 py-6 outline-none transition-transform duration-300"
        >
          <RefPinLogoMark
            variant="hero"
            state={logoState}
            svgRef={logoSvgRef}
            slotRef={slotRef}
            className="h-44 w-44 transition-transform duration-300 group-hover:scale-[1.03]"
          />
          <span className="mt-3 text-sm font-medium tracking-[0.28em] text-paper-ink/85">
            REFPIN
          </span>
          <span
            className={clsx(
              'mt-1.5 text-xs transition-colors duration-200',
              logoState === 'hovering' ? 'text-paper-goldtext' : 'text-paper-muted',
            )}
          >
            {promptCopy}
          </span>
        </button>

        {/* Sleek Spotlight-style Single-Line Command Pill (FTS5 Library Search + arXiv/URL Open) */}
        <form
          onSubmit={(e) => void handleRemoteSubmit(e)}
          className="mt-6 flex w-full max-w-xl items-center gap-1.5 rounded-full border border-[var(--hairline-strong)] bg-[var(--surface-elevated)] p-1.5 pl-4 shadow-[var(--card-shadow)] backdrop-blur-md transition-colors focus-within:border-[var(--amber-line)]"
        >
          {isUrlOrArxivInput ? (
            <Globe className="h-3.5 w-3.5 shrink-0 text-paper-gold" />
          ) : (
            <Search className="h-3.5 w-3.5 shrink-0 text-paper-muted" />
          )}
          <input
            ref={spotlightInputRef}
            value={remoteInput}
            onChange={(e) => {
              setRemoteInput(e.target.value);
              if (remoteError) setRemoteError(null);
            }}
            placeholder={t('landing.spotlightPlaceholder')}
            aria-label={t('landing.spotlightPlaceholder')}
            className="min-w-0 flex-1 bg-transparent text-xs text-paper-ink outline-none placeholder:text-paper-muted"
          />
          {remoteInput.trim() && isUrlOrArxivInput ? (
            <button
              type="submit"
              disabled={openingRemote}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-paper-gold px-3.5 py-1.5 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-50"
            >
              <span>{openingRemote ? t('landing.remoteFetching') : t('landing.remoteSubmit')}</span>
              <ArrowRight className="h-3 w-3" />
            </button>
          ) : remoteInput.trim() ? (
            <button
              type="button"
              aria-label={t('common.clear')}
              onClick={() => {
                setRemoteInput('');
                setLibraryHits([]);
                spotlightInputRef.current?.focus();
              }}
              className="inline-flex shrink-0 items-center justify-center rounded-full p-1.5 text-paper-muted transition-colors hover:bg-paper-bg hover:text-paper-ink"
            >
              {searchingLibrary ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-paper-gold" />
              ) : (
                <X className="h-3.5 w-3.5" />
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={onPickLocal}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-paper-bg/75 px-3 py-1.5 text-[11px] font-medium text-paper-muted transition-colors hover:border-[var(--hairline-strong)] hover:text-paper-ink"
            >
              <FolderOpen className="h-3 w-3 text-paper-gold" />
              <span>{t('landing.openLocalShort')}</span>
              <kbd className="hidden font-mono text-[10px] text-paper-muted sm:inline">Ctrl+O</kbd>
            </button>
          )}
        </form>

        {/* Live FTS5 Full-Library Search Results */}
        {remoteInput.trim() && !isUrlOrArxivInput && (
          <section
            aria-label={t('palette.groupLibrary')}
            data-library-search-results="true"
            className="mt-3 w-full max-w-xl rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface-elevated)] p-2.5 shadow-[var(--card-shadow)] backdrop-blur-md"
          >
            <div className="mb-1.5 flex items-center justify-between px-2 text-[11px] text-paper-muted">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Database className="h-3 w-3 text-paper-gold" />
                {searchingLibrary
                  ? t('landing.librarySearching')
                  : t('landing.libraryHitsHeading', { count: libraryHits.length })}
              </span>
            </div>
            {!searchingLibrary && libraryHits.length === 0 ? (
              <p className="px-2 py-2 text-xs text-paper-muted">{t('landing.libraryNoHits')}</p>
            ) : (
              <ul className="max-h-60 divide-y divide-paper-border/50 overflow-y-auto">
                {libraryHits.map((hit, idx) => {
                  const trimmedSnippet = hit.snippet.trim();
                  const showSnippet =
                    trimmedSnippet.length > 0 && trimmedSnippet !== hit.fileName.trim();
                  return (
                    <li key={`${hit.paperHash}-${hit.sourceKind}-${hit.pageNumber ?? 'p'}-${idx}`}>
                      <button
                        type="button"
                        onClick={() => onOpenLibraryHit?.(hit)}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-paper-bg/85"
                      >
                        <span className="mt-0.5 shrink-0 rounded bg-paper-goldbg px-1.5 py-0.5 text-[10px] font-medium text-paper-goldtext">
                          {t(ftsSourceLabelKey(hit.sourceKind))}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 text-xs font-medium text-paper-ink">
                            <span className="truncate">{hit.fileName}</span>
                            {hit.pageNumber ? (
                              <span className="shrink-0 font-mono text-[10.5px] text-paper-muted">
                                p.{hit.pageNumber}
                              </span>
                            ) : null}
                          </span>
                          {showSnippet && (
                            <span className="mt-0.5 block line-clamp-2 text-[11px] leading-relaxed text-paper-muted">
                              {renderFtsSnippet(hit.snippet)}
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {remoteError && (
          <p
            role="alert"
            className="mt-3 w-full max-w-xl rounded-xl border border-paper-goldborder bg-paper-goldbg/80 px-3.5 py-2 text-xs text-paper-ink"
          >
            {remoteError}
          </p>
        )}

        {/* Quiet Editorial Deck: Samples & Recent Papers (lightweight, borderless breathing room) */}
        <div className="mt-10 w-full max-w-xl space-y-6">
          <section>
            <h2 className="mb-2 px-1 text-[11px] font-medium tracking-wide text-paper-muted">
              {t('landing.samplesCompact')}
            </h2>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {SAMPLES.map((sample) => (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => onOpenSample(sample.id)}
                  className="group flex items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-colors hover:bg-paper-card/85"
                >
                  <FileText className="h-3.5 w-3.5 shrink-0 text-paper-gold/80 transition-colors group-hover:text-paper-gold" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-paper-ink/90 group-hover:text-paper-ink">
                      {sample.title}
                    </span>
                    <span className="block truncate text-[11px] text-paper-muted">
                      {sample.subtitle}
                    </span>
                  </span>
                  <ArrowRight className="h-3 w-3 shrink-0 text-paper-muted opacity-0 transition-all group-hover:translate-x-0.5 group-hover:text-paper-gold group-hover:opacity-100" />
                </button>
              ))}
            </div>
          </section>

          {recent.length > 0 && (
            <section>
              <h2 className="mb-2 px-1 text-[11px] font-medium tracking-wide text-paper-muted">
                {t('landing.recentCompact')}
              </h2>
              <ul className="divide-y divide-paper-border/50">
                {recent.slice(0, 6).map((entry) => (
                  <li key={entry.paperHash} className="group flex items-center gap-2 px-1">
                    <button
                      type="button"
                      onClick={() => onOpenRecent(entry)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-paper-card/75"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0 text-paper-muted group-hover:text-paper-gold" />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium text-paper-ink/90">
                        {entry.fileName}
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-[11px] text-paper-muted">
                        <span className="font-mono">
                          {t('reader.pageOf', { page: entry.lastPage, total: entry.numPages })}
                        </span>
                        {entry.pinCount > 0 && (
                          <span className="inline-flex items-center gap-0.5 text-paper-goldtext">
                            <Pin className="h-2.5 w-2.5" />
                            {entry.pinCount}
                          </span>
                        )}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={t('archive.removeName', { name: entry.fileName })}
                      title={t('archive.remove')}
                      onClick={() => onDeleteRecent(entry.paperHash)}
                      className="rounded-md p-1.5 text-paper-muted opacity-0 transition-opacity hover:bg-paper-card hover:text-paper-ink focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
