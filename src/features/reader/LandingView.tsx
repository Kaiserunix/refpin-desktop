import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  ArrowRight,
  BookOpen,
  Database,
  ExternalLink,
  FileText,
  FolderOpen,
  Globe,
  Loader2,
  Pin,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import { useI18n } from '../../i18n';
import { SAMPLES } from '../../config/samples';
import type {
  FullTextSearchHit,
  RecentPaperRecord,
  ScholarPaperHit,
  ScholarSortMode,
} from '../../domain/desktop';
import { desktopAdapter } from '../../platform/desktopAdapter';
import {
  buildGoogleScholarUrl,
  buildInstitutionalAccessUrl,
  formatAuthorLine,
  formatCitationCount,
  isStrictDoiInput,
} from '../../services/academicSearchUtils';
import { normalizePaperUrlInput } from '../../services/paperSession';
import { usePreferencesStore } from '../../state/preferencesStore';
import { ftsSourceLabelKey, renderFtsSnippet } from '../../ui/FtsSnippet';
import { RefPinGhostPaper, RefPinLogoMark, type RefPinLogoState } from './RefPinLogoMark';

import { LocalLibrary } from './LocalLibrary';
interface LandingViewProps {
  recent: RecentPaperRecord[];
  onPickLocal: () => void;
  onDropFile: (file: File) => void;
  onDropPaths?: (paths: string[]) => void;
  onOpenSample: (sampleId: string) => void;
  onOpenRecent: (record: RecentPaperRecord) => void;
  onOpenLibraryHit?: (hit: FullTextSearchHit) => void;
  onDeleteRecent: (paperHash: string) => void;
  onOpenRemote: (
    urlOrArxiv: string,
    preferredTitle?: string,
    hints?: { doi?: string; arxivId?: string },
  ) => Promise<unknown>;
  onOpenSearchSettings?: () => void;
  onOpenTranslateSettings?: () => void;
  onOpenBackup?: () => void;
  onOpenShortcuts?: () => void;
  /** DEV-only visual harness hook for deterministic screenshot verification */
  demoState?: RefPinLogoState | null;
}

function basenameFromPath(rawPath: string): string {
  const parts = rawPath.split(/[/\\]/);
  return parts[parts.length - 1] || rawPath;
}

function hasValidDragCoords(x: number, y: number): boolean {
  return Number.isFinite(x) && Number.isFinite(y) && (x > 0 || y > 0);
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
  onOpenSearchSettings,
  demoState = null,
}: LandingViewProps) {
  const { locale, t } = useI18n();
  const langShort: 'zh' | 'en' = locale === 'zh-CN' ? 'zh' : 'en';
  const academicSearchConfig = usePreferencesStore((s) => s.academicSearchConfig);
  const spotlightInputId = useId();
  const localTabId = useId();
  const onlineTabId = useId();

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
  const [localSearchError, setLocalSearchError] = useState<string | null>(null);

  const [searchScope, setSearchScope] = useState<'local' | 'online'>('local');
  const [manualLocalLock, setManualLocalLock] = useState(false);
  const [onlineSort, setOnlineSort] = useState<ScholarSortMode>('relevance');
  const [onlineHits, setOnlineHits] = useState<ScholarPaperHit[]>([]);
  const [searchingOnline, setSearchingOnline] = useState(false);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [onlinePartialRateLimit, setOnlinePartialRateLimit] = useState(false);
  const [openingHitId, setOpeningHitId] = useState<string | null>(null);
  const [resolvingOaIds, setResolvingOaIds] = useState<Record<string, boolean>>({});
  const [confirmedNoOaIds, setConfirmedNoOaIds] = useState<Record<string, boolean>>({});
  const [activeResultIdx, setActiveResultIdx] = useState<number>(-1);

  const userPickedScopeRef = useRef(false);
  const onlineReqSeqRef = useRef(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const spotlightInputRef = useRef<HTMLInputElement>(null);
  const logoSvgRef = useRef<SVGSVGElement>(null);
  const slotRef = useRef<SVGRectElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);

  // High-frequency pointer/drag tracking kept strictly in refs (AGENTS.md Rule #1: zero React re-renders)
  const dragDepthRef = useRef(0);
  const isFlyingRef = useRef(false);
  const ghostVisibleRef = useRef<boolean>(demoState === 'hovering');
  const pointerPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const ghostPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const rafRef = useRef<number | null>(null);
  const enterTimerRef = useRef<number | null>(null);
  const openTimerRef = useRef<number | null>(null);

  // Sync optional DEV demoState for visual verification
  useEffect(() => {
    if (!demoState) return;
    setLogoState(demoState);
    if (demoState === 'hovering') {
      ghostVisibleRef.current = true;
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
    ghostVisibleRef.current = false;
    if (ghostRef.current) {
      ghostRef.current.style.opacity = '';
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
      if (label) setGhostLabel(label);
      if (!hasValidDragCoords(initialX, initialY)) {
        setLogoState('hovering');
        return;
      }
      pointerPosRef.current = { x: initialX, y: initialY };
      if (!ghostVisibleRef.current) {
        ghostPosRef.current = { x: initialX, y: initialY };
        ghostVisibleRef.current = true;
        if (ghostRef.current && typeof ghostRef.current.getAnimations === 'function') {
          ghostRef.current.getAnimations().forEach((anim) => anim.cancel());
        }
        setGhostVisible(true);
      }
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
    [updateLogoProximity],
  );

  const cancelDragState = useCallback(() => {
    if (isFlyingRef.current) return;
    dragDepthRef.current = 0;
    pointerPosRef.current = { x: 0, y: 0 };
    ghostVisibleRef.current = false;
    stopGhostLoop();
    if (ghostRef.current) {
      if (typeof ghostRef.current.getAnimations === 'function') {
        ghostRef.current.getAnimations().forEach((anim) => anim.cancel());
      }
      ghostRef.current.style.opacity = '';
    }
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
        ghostVisibleRef.current = false;
        if (ghostRef.current) {
          ghostRef.current.style.opacity = '';
        }
        setGhostVisible(false);
        setLogoState('entering');
        onCommit();
        return;
      }

      isFlyingRef.current = true;
      ghostVisibleRef.current = true;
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
        ghostVisibleRef.current = false;
        if (ghostRef.current) {
          ghostRef.current.style.opacity = '';
        }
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
          const posX = event.position?.x;
          const posY = event.position?.y;
          if (typeof posX === 'number' && typeof posY === 'number' && hasValidDragCoords(posX, posY)) {
            startGhostTracking(posX, posY, label);
          } else if (hasValidDragCoords(pointerPosRef.current.x, pointerPosRef.current.y)) {
            startGhostTracking(pointerPosRef.current.x, pointerPosRef.current.y, label);
          } else {
            if (label) setGhostLabel(label);
            setLogoState('hovering');
          }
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
    const item = e.dataTransfer?.items?.[0];
    const label = item?.kind === 'file' ? undefined : undefined;
    if (hasValidDragCoords(e.clientX, e.clientY)) {
      startGhostTracking(e.clientX, e.clientY, label);
    } else if (!isFlyingRef.current) {
      setLogoState('hovering');
    }
  };

  const handleHtmlDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    if (!hasValidDragCoords(e.clientX, e.clientY)) {
      if (logoState !== 'hovering' && !isFlyingRef.current) {
        setLogoState('hovering');
      }
      return;
    }
    pointerPosRef.current = { x: e.clientX, y: e.clientY };
    if ((!ghostVisibleRef.current || logoState !== 'hovering' || rafRef.current === null) && !isFlyingRef.current) {
      startGhostTracking(e.clientX, e.clientY);
    }
  };

  const handleHtmlDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const related = e.relatedTarget as Node | null;
    if (!related || !e.currentTarget.contains(related)) {
      cancelDragState();
      return;
    }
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

  const isDoiInput = useMemo(() => isStrictDoiInput(remoteInput), [remoteInput]);
  const isUrlOrArxivInput = useMemo(
    () => !isDoiInput && Boolean(normalizePaperUrlInput(remoteInput)),
    [isDoiInput, remoteInput],
  );

  // Focus the dual-purpose Spotlight input when Ctrl+K is pressed on Home
  useEffect(() => {
    const onFocusSpotlight = () => {
      spotlightInputRef.current?.focus();
      spotlightInputRef.current?.select();
    };
    window.addEventListener('refpin:focus-landing-search', onFocusSpotlight);
    return () => window.removeEventListener('refpin:focus-landing-search', onFocusSpotlight);
  }, []);

  // Invalidate active highlight & stale OA flags whenever query changes, preserving explicit Local lock
  useEffect(() => {
    setActiveResultIdx(-1);
    setConfirmedNoOaIds({});
    if (isDoiInput) {
      userPickedScopeRef.current = false;
      setManualLocalLock(false);
      setSearchScope('online');
    } else if (!remoteInput.trim()) {
      userPickedScopeRef.current = false;
      setManualLocalLock(false);
      setSearchScope('local');
    }
  }, [remoteInput, isDoiInput]);

  // Debounced cross-paper FTS5 local search whenever non-URL text is typed
  useEffect(() => {
    const trimmed = remoteInput.trim();
    if (!trimmed || isUrlOrArxivInput || isDoiInput) {
      setLibraryHits([]);
      setLocalSearchError(null);
      setSearchingLibrary(false);
      return;
    }
    let cancelled = false;
    setSearchingLibrary(true);
    setLocalSearchError(null);
    const timer = window.setTimeout(() => {
      void desktopAdapter
        .searchLibrary(trimmed, 10)
        .then((hits) => {
          if (!cancelled) {
            setLibraryHits(hits);
            setLocalSearchError(null);
            setSearchingLibrary(false);
            if (!userPickedScopeRef.current) {
              if (hits.length > 0) {
                setSearchScope('local');
              } else if (academicSearchConfig.enabled && trimmed.length >= 2) {
                setSearchScope('online');
              }
            }
          }
        })
        .catch(() => {
          if (!cancelled) {
            setLibraryHits([]);
            setLocalSearchError(t('landing.localSearchFailed'));
            setSearchingLibrary(false);
          }
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [remoteInput, isUrlOrArxivInput, isDoiInput, academicSearchConfig.enabled, t]);

  const executeOnlineSearch = useCallback(
    (queryText: string, mode: 'auto' | 'keywords' | 'doi', sort: ScholarSortMode) => {
      const reqId = ++onlineReqSeqRef.current;
      setSearchingOnline(true);
      setOnlineError(null);
      setOnlinePartialRateLimit(false);

      void desktopAdapter
        .searchScholar({
          query: queryText,
          mode,
          sort,
          limit: mode === 'doi' ? 5 : 12,
          contactEmail: academicSearchConfig.contactEmail || undefined,
        })
        .then((resp) => {
          if (onlineReqSeqRef.current !== reqId) return;
          setOnlineHits(resp.hits);
          setOnlinePartialRateLimit(
            resp.sourceStatuses.some((s) => s.rateLimited) &&
              resp.sourceStatuses.some((s) => s.ok),
          );
          const allFailed =
            resp.sourceStatuses.length > 0 && resp.sourceStatuses.every((s) => !s.ok);
          setOnlineError(allFailed ? t('landing.onlineError') : null);
          setSearchingOnline(false);
        })
        .catch(() => {
          if (onlineReqSeqRef.current !== reqId) return;
          setOnlineHits([]);
          setOnlineError(t('landing.onlineError'));
          setSearchingOnline(false);
        });
    },
    [academicSearchConfig.contactEmail, t],
  );

  // Concurrent multi-source online academic search (450ms debounce for keywords, 220ms for DOI)
  useEffect(() => {
    const trimmed = remoteInput.trim();
    // Immediately invalidate any slower in-flight request before the new debounce window starts
    onlineReqSeqRef.current += 1;
    if (
      !academicSearchConfig.enabled ||
      manualLocalLock ||
      isUrlOrArxivInput ||
      (!isDoiInput && trimmed.length < 2)
    ) {
      setOnlineHits([]);
      setSearchingOnline(false);
      setOnlineError(null);
      setOnlinePartialRateLimit(false);
      return;
    }

    const delayMs = isDoiInput ? 220 : 450;
    const mode = isDoiInput ? 'doi' : 'keywords';
    setOnlineHits([]);
    setSearchingOnline(true);
    const timer = window.setTimeout(() => {
      executeOnlineSearch(trimmed, mode, onlineSort);
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    remoteInput,
    manualLocalLock,
    isUrlOrArxivInput,
    isDoiInput,
    onlineSort,
    academicSearchConfig.enabled,
    executeOnlineSearch,
  ]);

  const handleOpenOnlinePdf = useCallback(
    async (pdfUrl: string, title: string, hitId: string, hit?: ScholarPaperHit) => {
      if (openingRemote) return;
      setRemoteError(null);
      setOpeningRemote(true);
      setOpeningHitId(hitId);
      setLogoState('entering');
      try {
        await onOpenRemote(pdfUrl, title, {
          doi: hit?.doi ?? undefined,
          arxivId: hit?.arxivId ?? undefined,
        });
        setRemoteInput('');
      } catch (err) {
        setLogoState('empty');
        setRemoteError(err instanceof Error ? err.message : String(err));
      } finally {
        setOpeningRemote(false);
        setOpeningHitId(null);
      }
    },
    [openingRemote, onOpenRemote],
  );

  const handleResolveOa = useCallback(
    async (hit: ScholarPaperHit) => {
      if (!hit.doi || resolvingOaIds[hit.id]) return;
      setResolvingOaIds((prev) => ({ ...prev, [hit.id]: true }));
      try {
        const res = await desktopAdapter.resolveScholarOa(
          hit.doi,
          academicSearchConfig.contactEmail || undefined,
        );
        if (res.openAccessPdfUrl) {
          setOnlineHits((prev) =>
            prev.map((item) =>
              item.id === hit.id
                ? {
                    ...item,
                    openAccessPdfUrl: res.openAccessPdfUrl,
                    landingUrl: item.landingUrl || res.landingUrl,
                  }
                : item,
            ),
          );
          await handleOpenOnlinePdf(res.openAccessPdfUrl, hit.title, hit.id, hit);
        } else {
          setConfirmedNoOaIds((prev) => ({ ...prev, [hit.id]: true }));
          if (res.landingUrl) {
            setOnlineHits((prev) =>
              prev.map((item) =>
                item.id === hit.id && !item.landingUrl
                  ? { ...item, landingUrl: res.landingUrl }
                  : item,
              ),
            );
          }
        }
      } catch {
        setRemoteError(t('landing.oaCheckFailed'));
      } finally {
        setResolvingOaIds((prev) => ({ ...prev, [hit.id]: false }));
      }
    },
    [academicSearchConfig.contactEmail, handleOpenOnlinePdf, resolvingOaIds, t],
  );

  const handleOpenExternal = useCallback(async (url: string) => {
    try {
      await desktopAdapter.openExternalUrl(url);
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const activateOnlineHit = useCallback(
    (hit: ScholarPaperHit) => {
      if (hit.openAccessPdfUrl) {
        void handleOpenOnlinePdf(hit.openAccessPdfUrl, hit.title, hit.id, hit);
        return;
      }
      if (hit.doi && !confirmedNoOaIds[hit.id]) {
        void handleResolveOa(hit);
        return;
      }
      const rawLanding = hit.landingUrl || (hit.doi ? `https://doi.org/${hit.doi}` : null);
      const target = rawLanding
        ? buildInstitutionalAccessUrl(rawLanding, academicSearchConfig.ezproxyPrefix)
        : buildGoogleScholarUrl(hit.title);
      if (target) {
        void handleOpenExternal(target);
      }
    },
    [
      academicSearchConfig.ezproxyPrefix,
      confirmedNoOaIds,
      handleOpenExternal,
      handleOpenOnlinePdf,
      handleResolveOa,
    ],
  );

  const handleRemoteSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = remoteInput.trim();
    if (!trimmed || openingRemote) return;
    if (!isUrlOrArxivInput) {
      if (searchScope === 'local' && libraryHits.length > 0 && onOpenLibraryHit) {
        const idx = activeResultIdx >= 0 && activeResultIdx < libraryHits.length ? activeResultIdx : 0;
        onOpenLibraryHit(libraryHits[idx]);
        return;
      }
      if (searchScope === 'online' && onlineHits.length > 0) {
        const idx = activeResultIdx >= 0 && activeResultIdx < onlineHits.length ? activeResultIdx : 0;
        activateOnlineHit(onlineHits[idx]);
        return;
      }
      if (academicSearchConfig.enabled && (isDoiInput || trimmed.length >= 2)) {
        userPickedScopeRef.current = true;
        setSearchScope('online');
        executeOnlineSearch(trimmed, isDoiInput ? 'doi' : 'keywords', onlineSort);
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

  const handleSpotlightKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && remoteInput) {
      e.preventDefault();
      setRemoteInput('');
      setLibraryHits([]);
      setOnlineHits([]);
      setRemoteError(null);
      setActiveResultIdx(-1);
      return;
    }
    if (isUrlOrArxivInput || !remoteInput.trim()) return;

    const currentCount = searchScope === 'local' ? libraryHits.length : onlineHits.length;

    if (e.key === 'ArrowDown' && currentCount > 0) {
      e.preventDefault();
      setActiveResultIdx((prev) => (prev + 1) % currentCount);
      return;
    }
    if (e.key === 'ArrowUp' && currentCount > 0) {
      e.preventDefault();
      setActiveResultIdx((prev) => (prev <= 0 ? currentCount - 1 : prev - 1));
      return;
    }
    // IME-safe Enter handling (modern-web-guidance: ime-safe-enter-submit)
    if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing || e.keyCode === 229) {
        e.preventDefault();
        return;
      }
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

      {/* Main Centered Frameless Stage */}
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center px-6 pb-10 pt-6">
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

        {/* Sleek Spotlight-style Single-Line Command Pill (FTS5 Library + Multi-Source Academic Search + arXiv/DOI/URL) */}
        <div role="search" className="mt-6 flex w-full max-w-xl flex-col items-center">
          <form
            onSubmit={(e) => void handleRemoteSubmit(e)}
            className="flex w-full items-center gap-1.5 rounded-full border border-[var(--hairline-strong)] bg-[var(--surface-elevated)] p-1.5 pl-4 shadow-[var(--card-shadow)] backdrop-blur-md transition-colors focus-within:border-[var(--amber-line)]"
          >
            <label htmlFor={spotlightInputId} className="sr-only">
              {t('landing.spotlightPlaceholder')}
            </label>
            {isUrlOrArxivInput || isDoiInput ? (
              <Globe className="h-3.5 w-3.5 shrink-0 text-paper-gold" aria-hidden="true" />
            ) : (
              <Search className="h-3.5 w-3.5 shrink-0 text-paper-muted" aria-hidden="true" />
            )}
            <input
              id={spotlightInputId}
              ref={spotlightInputRef}
              type="search"
              name="spotlightQuery"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="search"
              value={remoteInput}
              onKeyDown={handleSpotlightKeyDown}
              onChange={(e) => {
                setRemoteInput(e.target.value);
                if (remoteError) setRemoteError(null);
              }}
              placeholder={t('landing.spotlightPlaceholder')}
              className="min-w-0 flex-1 bg-transparent text-xs text-paper-ink outline-none placeholder:text-paper-muted [&::-webkit-search-cancel-button]:hidden"
            />
            {remoteInput.trim() && isUrlOrArxivInput ? (
              <button
                type="submit"
                disabled={openingRemote}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-paper-goldtext px-3.5 py-1.5 text-xs font-medium text-[#fffaf2] transition hover:opacity-90 disabled:opacity-50 [[data-theme='dark']_&]:bg-paper-gold [[data-theme='dark']_&]:text-paper-bg"
              >
                <span>{openingRemote ? t('landing.remoteFetching') : t('landing.remoteSubmit')}</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : remoteInput.trim() ? (
              <button
                type="button"
                aria-label={t('common.clear')}
                onClick={() => {
                  setRemoteInput('');
                  setLibraryHits([]);
                  setOnlineHits([]);
                  setRemoteError(null);
                  setActiveResultIdx(-1);
                  spotlightInputRef.current?.focus();
                }}
                className="inline-flex shrink-0 items-center justify-center rounded-full p-1.5 text-paper-muted transition-colors hover:bg-paper-bg hover:text-paper-ink"
              >
                {searchingLibrary || searchingOnline ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-paper-gold" aria-hidden="true" />
                ) : (
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={onPickLocal}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--hairline)] bg-paper-bg/75 px-3 py-1.5 text-[11px] font-medium text-paper-muted transition-colors hover:border-[var(--hairline-strong)] hover:text-paper-ink"
              >
                <FolderOpen className="h-3 w-3 text-paper-gold" aria-hidden="true" />
                <span>{t('landing.openLocalShort')}</span>
                <kbd className="hidden font-mono text-[10px] text-paper-muted sm:inline">Ctrl+O</kbd>
              </button>
            )}
          </form>

          {/* Unified Quiet Results Card (Local FTS5 Library + Concurrent Multi-Source Online Academic Search) */}
          {remoteInput.trim() && !isUrlOrArxivInput && (
            <div
              data-library-search-results="true"
              data-search-scope={searchScope}
              className="mt-3 w-full rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface-elevated)] p-2.5 shadow-[var(--card-shadow)] backdrop-blur-md"
            >
              {/* Quiet Scope Tablist + Online Sort Whisper */}
              <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-[color:var(--hairline)] px-1.5 pb-1.5 text-[11px]">
                <div
                  role="tablist"
                  aria-label={t('palette.groupLibrary')}
                  className="flex items-center gap-3"
                >
                  {!isDoiInput && (
                    <button
                      id={localTabId}
                      type="button"
                      role="tab"
                      aria-selected={searchScope === 'local'}
                      tabIndex={searchScope === 'local' ? 0 : -1}
                      onClick={() => {
                        userPickedScopeRef.current = true;
                        setManualLocalLock(true);
                        setSearchScope('local');
                        setActiveResultIdx(-1);
                      }}
                      onKeyDown={(ev) => {
                        if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
                          ev.preventDefault();
                          userPickedScopeRef.current = true;
                          setManualLocalLock(false);
                          setSearchScope('online');
                          setActiveResultIdx(-1);
                          document.getElementById(onlineTabId)?.focus();
                        }
                      }}
                      className={clsx(
                        'inline-flex items-center gap-1 pb-0.5 transition-colors',
                        searchScope === 'local'
                          ? 'border-b-[1.5px] border-paper-gold font-medium text-paper-ink'
                          : 'text-paper-muted hover:text-paper-ink',
                      )}
                    >
                      <Database className="h-3 w-3 text-paper-gold" aria-hidden="true" />
                      <span>{t('landing.tabLocal')}</span>
                      <span className="font-mono text-[10px] text-paper-muted">
                        {searchingLibrary ? '…' : libraryHits.length}
                      </span>
                    </button>
                  )}

                  <button
                    id={onlineTabId}
                    type="button"
                    role="tab"
                    aria-selected={searchScope === 'online'}
                    tabIndex={searchScope === 'online' ? 0 : -1}
                    onClick={() => {
                      userPickedScopeRef.current = true;
                      setManualLocalLock(false);
                      setSearchScope('online');
                      setActiveResultIdx(-1);
                    }}
                    onKeyDown={(ev) => {
                      if (!isDoiInput && (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')) {
                        ev.preventDefault();
                        userPickedScopeRef.current = true;
                        setSearchScope('local');
                        setActiveResultIdx(-1);
                        document.getElementById(localTabId)?.focus();
                      }
                    }}
                    className={clsx(
                      'inline-flex items-center gap-1 pb-0.5 transition-colors',
                      searchScope === 'online'
                        ? 'border-b-[1.5px] border-paper-gold font-medium text-paper-ink'
                        : 'text-paper-muted hover:text-paper-ink',
                    )}
                  >
                    <Globe className="h-3 w-3 text-paper-gold" aria-hidden="true" />
                    <span>{isDoiInput ? t('landing.onlineDoiHint') : t('landing.tabOnline')}</span>
                    {academicSearchConfig.enabled && (
                      <span className="font-mono text-[10px] text-paper-muted">
                        {searchingOnline ? '…' : onlineHits.length}
                      </span>
                    )}
                  </button>
                </div>

                {/* Quiet inline sort links for Online results (zero pill clutter) */}
                {searchScope === 'online' && academicSearchConfig.enabled && !isDoiInput && (
                  <div className="flex items-center gap-2 text-[10.5px]">
                    {(
                      [
                        ['relevance', t('landing.onlineSortRelevance')],
                        ['citations', t('landing.onlineSortCitations')],
                        ['newest', t('landing.onlineSortNewest')],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={onlineSort === mode}
                        onClick={() => setOnlineSort(mode)}
                        className={clsx(
                          'transition-colors',
                          onlineSort === mode
                            ? 'font-medium text-paper-goldtext'
                            : 'text-paper-muted hover:text-paper-ink',
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Polite screen-reader summary (settled results only) */}
              <div className="sr-only" role="status" aria-live="polite">
                {searchScope === 'local'
                  ? !searchingLibrary
                    ? t('landing.libraryHitsHeading', { count: libraryHits.length })
                    : ''
                  : !searchingOnline
                    ? t('landing.onlineHitsHeading', { count: onlineHits.length })
                    : ''}
              </div>

              {/* Local FTS5 Panel */}
              {searchScope === 'local' && !isDoiInput && (
                <div role="tabpanel" aria-labelledby={localTabId}>
                  {searchingLibrary && libraryHits.length === 0 ? (
                    <p className="inline-flex items-center gap-1.5 px-2 py-2.5 text-xs text-paper-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-paper-gold" aria-hidden="true" />
                      {t('landing.librarySearching')}
                    </p>
                  ) : localSearchError ? (
                    <p role="alert" className="px-2 py-2 text-xs text-paper-goldtext">
                      {localSearchError}
                    </p>
                  ) : !searchingLibrary && libraryHits.length === 0 ? (
                    <p className="px-2 py-2 text-xs text-paper-muted">{t('landing.libraryNoHits')}</p>
                  ) : (
                    <ul className="max-h-72 divide-y divide-paper-border/50 overflow-y-auto">
                      {libraryHits.map((hit, idx) => {
                        const trimmedSnippet = hit.snippet.trim();
                        const showSnippet =
                          trimmedSnippet.length > 0 && trimmedSnippet !== hit.fileName.trim();
                        const active = idx === activeResultIdx;
                        return (
                          <li key={`${hit.paperHash}-${hit.sourceKind}-${hit.pageNumber ?? 'p'}-${idx}`}>
                            <button
                              type="button"
                              onClick={() => onOpenLibraryHit?.(hit)}
                              className={clsx(
                                'flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors',
                                active ? 'bg-[var(--amber-soft)]' : 'hover:bg-paper-bg/85',
                              )}
                            >
                              <span className="mt-0.5 shrink-0 rounded bg-paper-goldbg px-1.5 py-0.5 text-[10px] font-medium text-paper-goldtext">
                                {t(ftsSourceLabelKey(hit.sourceKind))}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-1.5 text-xs font-medium text-paper-ink">
                                  <span className="truncate">{hit.fileName || t('canvas.scopeCross')}</span>
                                  {hit.pageNumber ? (
                                    <span className="shrink-0 font-mono text-[10.5px] text-paper-muted">
                                      p.{hit.pageNumber}
                                    </span>
                                  ) : null}
                                </span>
                                {showSnippet && (
                                  <span
                                    className={clsx(
                                      'mt-0.5 block line-clamp-2 text-[11px] leading-relaxed',
                                      active ? 'text-[var(--paper-ink-2)]' : 'text-paper-muted',
                                    )}
                                  >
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
                </div>
              )}

              {/* Online Multi-Source Academic Search Panel */}
              {searchScope === 'online' && (
                <div role="tabpanel" aria-labelledby={onlineTabId} data-online-search-panel="true">
                  {!academicSearchConfig.enabled ? (
                    <div className="flex items-center justify-between gap-2 px-2 py-2.5 text-xs text-paper-muted">
                      <span>{t('landing.onlineDisabled')}</span>
                      {onOpenSearchSettings && (
                        <button
                          type="button"
                          onClick={onOpenSearchSettings}
                          className="shrink-0 rounded-md border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2 py-0.5 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
                        >
                          {t('landing.onlineOpenSettings')}
                        </button>
                      )}
                    </div>
                  ) : searchingOnline && onlineHits.length === 0 ? (
                    <p className="inline-flex items-center gap-1.5 px-2 py-2.5 text-xs text-paper-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-paper-gold" aria-hidden="true" />
                      {t('landing.onlineSearching')}
                    </p>
                  ) : onlineError && onlineHits.length === 0 ? (
                    <p className="px-2 py-2.5 text-xs text-paper-muted">{onlineError}</p>
                  ) : !searchingOnline && onlineHits.length === 0 ? (
                    <p className="px-2 py-2.5 text-xs text-paper-muted">{t('landing.onlineNoHits')}</p>
                  ) : (
                    <>
                      {onlinePartialRateLimit && (
                        <p className="mb-1 px-2 text-[10.5px] text-paper-muted">
                          {t('landing.onlineRateLimited')}
                        </p>
                      )}
                      <ul className="max-h-80 divide-y divide-paper-border/50 overflow-y-auto">
                        {onlineHits.map((hit, idx) => {
                          const active = idx === activeResultIdx;
                          const authorText = formatAuthorLine(hit.authors);
                          const citedFmt = formatCitationCount(hit.citedByCount, langShort);
                          const isOpeningThis = openingHitId === hit.id;
                          const isResolvingOa = Boolean(resolvingOaIds[hit.id]);
                          const confirmedNoOa = Boolean(confirmedNoOaIds[hit.id]);
                          const hasProxy = Boolean(academicSearchConfig.ezproxyPrefix.trim());
                          const rawLanding =
                            hit.landingUrl || (hit.doi ? `https://doi.org/${hit.doi}` : null);
                          const publisherHref = rawLanding
                            ? buildInstitutionalAccessUrl(
                                rawLanding,
                                academicSearchConfig.ezproxyPrefix,
                              )
                            : null;
                          const scholarHref = buildGoogleScholarUrl(hit.title);
                          const sourceTag = hit.arxivId
                            ? 'arXiv'
                            : hit.openAccessPdfUrl
                              ? 'OA'
                              : null;

                          const metaParts: string[] = [];
                          if (authorText) metaParts.push(authorText);
                          if (hit.year) metaParts.push(String(hit.year));
                          if (hit.venue && !/^arxiv$/i.test(hit.venue)) metaParts.push(hit.venue);
                          if (citedFmt) {
                            metaParts.push(t('landing.onlineCitedShort', { count: citedFmt }));
                          }

                          return (
                            <li
                              key={hit.id}
                              data-scholar-hit={hit.id}
                              className={clsx(
                                'flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors',
                                active ? 'bg-[var(--amber-soft)]' : 'hover:bg-paper-bg/85',
                              )}
                            >
                              <div className="min-w-0 flex-1">
                                <p className="line-clamp-2 text-[12.5px] font-medium leading-snug text-paper-ink">
                                  {hit.title}
                                </p>
                                <div
                                  className={clsx(
                                    'mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px]',
                                    active ? 'text-[var(--paper-ink-2)]' : 'text-paper-muted',
                                  )}
                                >
                                  {metaParts.map((part, pIdx) => (
                                    <span key={`${hit.id}-m-${pIdx}`} className="inline-flex items-center gap-1.5">
                                      {pIdx > 0 && <span aria-hidden="true">·</span>}
                                      <span className={pIdx === 2 ? 'max-w-[160px] truncate' : undefined}>
                                        {part}
                                      </span>
                                    </span>
                                  ))}
                                  {sourceTag && (
                                    <span className="ml-0.5 rounded bg-[var(--hover-wash)] px-1 py-0.2 font-mono text-[10px] text-[var(--paper-ink-2)]">
                                      {sourceTag}
                                    </span>
                                  )}
                                </div>
                                {confirmedNoOa && !hit.openAccessPdfUrl && (
                                  <p className="mt-1 text-[10.5px] text-paper-muted">
                                    {t('landing.onlineNoOa')}
                                  </p>
                                )}
                              </div>

                              <div className="flex shrink-0 flex-col items-end gap-1 pt-0.5">
                                {hit.openAccessPdfUrl ? (
                                  <button
                                    type="button"
                                    disabled={openingRemote}
                                    aria-label={`${t('landing.onlineOpenPdf')}: ${hit.title}`}
                                    onClick={() =>
                                      void handleOpenOnlinePdf(
                                        hit.openAccessPdfUrl!,
                                        hit.title,
                                        hit.id,
                                        hit,
                                      )
                                    }
                                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)] disabled:opacity-50"
                                  >
                                    {isOpeningThis ? (
                                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                    ) : (
                                      <BookOpen className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    <span>
                                      {isOpeningThis
                                        ? t('landing.onlineOpeningPdf')
                                        : t('landing.onlineOpenPdf')}
                                    </span>
                                  </button>
                                ) : hit.doi && !confirmedNoOa ? (
                                  <button
                                    type="button"
                                    disabled={isResolvingOa}
                                    aria-label={`${t('landing.onlineFindOa')}: ${hit.title}`}
                                    onClick={() => void handleResolveOa(hit)}
                                    className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-[color:var(--hairline-strong)] px-2 py-1 text-[11px] text-paper-ink transition-colors hover:bg-[var(--hover-wash)] disabled:opacity-50"
                                  >
                                    {isResolvingOa ? (
                                      <Loader2 className="h-3 w-3 animate-spin text-paper-gold" aria-hidden="true" />
                                    ) : (
                                      <Sparkles className="h-3 w-3 text-paper-gold" aria-hidden="true" />
                                    )}
                                    <span>
                                      {isResolvingOa
                                        ? t('landing.onlineFindingOa')
                                        : t('landing.onlineFindOa')}
                                    </span>
                                  </button>
                                ) : null}

                                {!hit.openAccessPdfUrl && (
                                  <div className="flex items-center gap-2 text-[10.5px]">
                                    {publisherHref && (
                                      <button
                                        type="button"
                                        aria-label={`${hasProxy ? t('landing.onlinePublisherProxy') : t('landing.onlinePublisher')}: ${hit.title}`}
                                        onClick={() => void handleOpenExternal(publisherHref)}
                                        className="inline-flex items-center gap-0.5 text-paper-muted transition-colors hover:text-paper-ink"
                                      >
                                        <span>
                                          {hasProxy
                                            ? t('landing.onlinePublisherProxy')
                                            : t('landing.onlinePublisher')}
                                        </span>
                                        <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      aria-label={`${t('landing.onlineScholar')}: ${hit.title}`}
                                      onClick={() => void handleOpenExternal(scholarHref)}
                                      className="inline-flex items-center gap-0.5 text-paper-muted transition-colors hover:text-paper-ink"
                                    >
                                      <span>{t('landing.onlineScholar')}</span>
                                      <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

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

          <LocalLibrary open={(path) => onDropPaths?.([path])} />
        </div>
      </div>
    </div>
  );
}
