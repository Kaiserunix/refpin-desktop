import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Languages,
  Loader2,
  MessageSquarePlus,
  Pin,
  RotateCw,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import {
  TRANSLATE_PRESETS,
  type ExplainTargetRequest,
  type TranslateProfile,
} from '../../domain/desktop';
import { getCachedPageLines, nearestLineIndex } from '../../engine/pageLinesCache';
import { useI18n } from '../../i18n';
import { desktopAdapter } from '../../platform/desktopAdapter';
import {
  hashBlockText,
  providerCacheKey,
  translateBatchViaLlm,
} from '../../services/desktopTranslator';
import { useOverlayStore } from '../../state/overlayStore';
import { usePreferencesStore } from '../../state/preferencesStore';
import { useTabsStore } from '../../state/tabsStore';
import type {
  GlossaryEntry,
  Highlight,
  HighlightSelection,
  NormalizedRect,
} from '../../types/paper';
import {
  HIGHLIGHT_PALETTE,
  clampFloatingPosition,
  extractSelectionFromContainer,
  type ExtractedSelection,
  type FloatingPosition,
  type HighlightColor,
} from '../../utils/highlights';

export interface SelectionPinPayload {
  text: string;
  pageNumber: number;
  rect?: NormalizedRect;
}

export interface SelectionToolbarProps {
  tabId: string;
  paperHash: string | null;
  paperTitle: string;
  containerRef: RefObject<HTMLElement | null>;
  glossaryMap?: Record<string, GlossaryEntry>;
  onHighlight?: (pages: HighlightSelection[], color: Highlight['color'], note?: string) => void;
  onExplain?: (request: ExplainTargetRequest) => void;
  onPinSelection?: (selection: SelectionPinPayload) => void;
}

interface TranslationState {
  open: boolean;
  collapsed: boolean;
  loading: boolean;
  text: string | null;
  error: string | null;
  needsConfig: boolean;
}

const INITIAL_TRANSLATION: TranslationState = {
  open: false,
  collapsed: false,
  loading: false,
  text: null,
  error: null,
  needsConfig: false,
};

function mentionsTermBoundary(text: string, term: string): boolean {
  if (!term || !text.includes(term)) return false;
  const insideWord = (ch = '') =>
    /[\p{L}\p{M}\p{N}_]/u.test(ch) && !/\p{Script=Han}/u.test(ch);
  let pos = text.indexOf(term);
  while (pos >= 0) {
    if (!insideWord(text[pos - 1]) && !insideWord(text[pos + term.length])) return true;
    pos = text.indexOf(term, pos + term.length);
  }
  return false;
}

function isProfileConfiguredForSelection(profile: TranslateProfile): boolean {
  if (profile.providerKind === 'deterministic_eval') return true;
  if (!profile.apiBaseUrl.trim() || !profile.model.trim()) return false;
  const isLocal =
    profile.providerKind === 'ollama' ||
    /^http:\/\/(?:localhost|127\.0\.0\.1)\b/i.test(profile.apiBaseUrl.trim());
  return isLocal || Boolean(profile.apiKey.trim());
}

function buildSelectionContext(
  tabId: string,
  selection: ExtractedSelection,
  propGlossaryMap?: Record<string, GlossaryEntry>,
): { contextLines: string[]; glossaryTerms: GlossaryEntry[] } {
  const tab = useTabsStore.getState().tabs.find((item) => item.id === tabId);
  const resolvedGlossary = propGlossaryMap ?? tab?.glossaryMap ?? {};
  const cachedPages = tab?.pdfDoc ? getCachedPageLines(tab.pdfDoc) : undefined;

  const contextLines: string[] = [];
  if (cachedPages) {
    const first = selection.pages[0];
    const last = selection.pages[selection.pages.length - 1];
    const firstLines = first ? cachedPages[first.pageNumber] : undefined;
    const firstRect = first?.rects[0];

    if (first && firstLines?.length && firstRect) {
      const startIdx = nearestLineIndex(
        firstLines,
        firstRect.x,
        firstRect.y + firstRect.height / 2,
      );
      const lastRect = last?.rects[last.rects.length - 1] ?? firstRect;
      const endIdx =
        last && last.pageNumber === first.pageNumber
          ? nearestLineIndex(
              firstLines,
              lastRect.x + lastRect.width,
              lastRect.y + lastRect.height / 2,
            )
          : startIdx;

      if (startIdx >= 0) {
        const lo = Math.max(0, Math.min(startIdx, endIdx >= 0 ? endIdx : startIdx) - 5);
        const hi = Math.min(
          firstLines.length - 1,
          Math.max(startIdx, endIdx >= 0 ? endIdx : startIdx) + 5,
        );
        const snippet = firstLines
          .slice(lo, hi + 1)
          .map((line) => line.text.trim())
          .filter(Boolean)
          .join(' ');
        if (snippet) contextLines.push(snippet.slice(0, 1400));
      }
    }
  }

  const combinedText = [selection.cleanText, ...contextLines].join('\n');
  const glossaryTerms: GlossaryEntry[] = [];
  for (const entry of Object.values(resolvedGlossary)) {
    if (glossaryTerms.length >= 12) break;
    if (mentionsTermBoundary(combinedText, entry.term)) {
      glossaryTerms.push(entry);
    }
  }

  return { contextLines, glossaryTerms };
}

function truncateTitle(text: string): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= 56) return singleLine;
  return `${singleLine.slice(0, 55).trimEnd()}…`;
}

export function SelectionToolbar({
  tabId,
  paperHash,
  paperTitle,
  containerRef,
  glossaryMap,
  onHighlight,
  onExplain,
  onPinSelection,
}: SelectionToolbarProps) {
  const { t } = useI18n();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const translateSeqRef = useRef(0);

  const [active, setActive] = useState<ExtractedSelection | null>(null);
  const [pos, setPos] = useState<FloatingPosition>({ left: 0, top: 0, placement: 'above' });
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteColor, setNoteColor] = useState<HighlightColor>('amber');
  const [noteDraft, setNoteDraft] = useState('');
  const [translation, setTranslation] = useState<TranslationState>(INITIAL_TRANSLATION);
  const [copiedTranslation, setCopiedTranslation] = useState(false);

  const dismiss = useCallback(() => {
    translateSeqRef.current += 1;
    setActive(null);
    setNoteOpen(false);
    setNoteDraft('');
    setTranslation(INITIAL_TRANSLATION);
    setCopiedTranslation(false);
  }, []);

  const syncSelection = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const extracted = extractSelectionFromContainer(window.getSelection(), container);
    if (!extracted) return;
    translateSeqRef.current += 1;
    setActive(extracted);
    setNoteOpen(false);
    setNoteDraft('');
    setTranslation(INITIAL_TRANSLATION);
    setCopiedTranslation(false);
  }, [containerRef]);

  // Listen for text selections inside containerRef (mouseup & keyboard shift-selection)
  useEffect(() => {
    let frameId: number | null = null;
    const scheduleSync = (target: EventTarget | null) => {
      if (target instanceof Node && toolbarRef.current?.contains(target)) return;
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        syncSelection();
      });
    };

    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 0) return;
      scheduleSync(event.target);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return;
      if (
        event.shiftKey ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')
      ) {
        scheduleSync(event.target);
      }
    };

    document.addEventListener('mouseup', onMouseUp);
    document.addEventListener('keyup', onKeyUp);
    return () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      document.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('keyup', onKeyUp);
    };
  }, [syncSelection]);

  // Dismiss cleanly on Escape, scroll, or outside click
  useEffect(() => {
    if (!active) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        dismiss();
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && toolbarRef.current?.contains(event.target)) return;
      dismiss();
    };

    const onScroll = (event: Event) => {
      if (event.target instanceof Node && toolbarRef.current?.contains(event.target)) return;
      dismiss();
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    const container = containerRef.current;
    container?.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      container?.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [active, containerRef, dismiss]);

  const recalcPosition = useCallback(() => {
    if (!active) return;
    const el = toolbarRef.current;
    const width = el?.offsetWidth || (translation.open || noteOpen ? 360 : 460);
    const height = el?.offsetHeight || 44;
    setPos(
      clampFloatingPosition(active.anchorRect, width, height, {
        preferredPlacement: 'above',
        margin: 12,
        gap: 10,
      }),
    );
  }, [active, noteOpen, translation.open]);

  useLayoutEffect(() => {
    if (!active) return;
    recalcPosition();
    const el = toolbarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(recalcPosition);
    obs.observe(el);
    window.addEventListener('resize', recalcPosition);
    return () => {
      obs.disconnect();
      window.removeEventListener('resize', recalcPosition);
    };
  }, [active, recalcPosition, translation.collapsed, translation.text, translation.error]);

  const commitHighlight = useCallback(
    (color: HighlightColor, note?: string) => {
      if (!active) return;
      const trimmedNote = note?.trim() || undefined;
      if (onHighlight) {
        onHighlight(active.pages, color, trimmedNote);
      } else {
        useTabsStore.getState().addHighlights(tabId, active.pages, color, trimmedNote);
      }
      window.getSelection()?.removeAllRanges();
      dismiss();
    },
    [active, dismiss, onHighlight, tabId],
  );

  const handleCleanCopy = useCallback(async () => {
    if (!active) return;
    try {
      await navigator.clipboard.writeText(active.cleanText);
      useOverlayStore.getState().showToast(t('selection.copiedClean'));
      window.getSelection()?.removeAllRanges();
      dismiss();
    } catch {
      useOverlayStore.getState().showToast(t('copy.failed'));
    }
  }, [active, dismiss, t]);

  const runSelectionTranslation = useCallback(
    async (bypassCache: boolean, overrideProfile?: TranslateProfile) => {
      if (!active) return;
      const profile = overrideProfile ?? usePreferencesStore.getState().translateProfile;
      const seq = ++translateSeqRef.current;

      if (!isProfileConfiguredForSelection(profile)) {
        setTranslation({
          open: true,
          collapsed: false,
          loading: false,
          text: null,
          error: t('translate.configureFirst'),
          needsConfig: true,
        });
        return;
      }

      setTranslation({
        open: true,
        collapsed: false,
        loading: true,
        text: null,
        error: null,
        needsConfig: false,
      });

      const blockHash = hashBlockText(active.cleanText);
      const pKey = providerCacheKey(profile);

      if (!bypassCache && paperHash) {
        try {
          const cached = await desktopAdapter.getTranslations(
            paperHash,
            pKey,
            profile.model,
            profile.targetLang,
          );
          if (seq !== translateSeqRef.current) return;
          if (cached[blockHash]) {
            setTranslation({
              open: true,
              collapsed: false,
              loading: false,
              text: cached[blockHash],
              error: null,
              needsConfig: false,
            });
            return;
          }
        } catch {
          // Continue to live translation
        }
      }

      try {
        const tab = useTabsStore.getState().tabs.find((item) => item.id === tabId);
        const resolvedGlossary = glossaryMap ?? tab?.glossaryMap;
        const [translated] = await translateBatchViaLlm([active.cleanText], profile, {
          paperTitle,
          glossaryMap: resolvedGlossary,
        });
        if (seq !== translateSeqRef.current) return;
        const resultText = translated?.trim() || active.cleanText;
        if (paperHash) {
          void desktopAdapter
            .putTranslations(paperHash, pKey, profile.model, profile.targetLang, [
              { blockHash, translatedText: resultText },
            ])
            .catch(() => {});
        }
        setTranslation({
          open: true,
          collapsed: false,
          loading: false,
          text: resultText,
          error: null,
          needsConfig: false,
        });
      } catch (err) {
        if (seq !== translateSeqRef.current) return;
        const message = err instanceof Error && err.message ? err.message : t('translate.retry');
        setTranslation({
          open: true,
          collapsed: false,
          loading: false,
          text: null,
          error: message,
          needsConfig: false,
        });
      }
    },
    [active, glossaryMap, paperHash, paperTitle, t, tabId],
  );

  const handleEnableOfflinePreview = useCallback(() => {
    const evalPreset = TRANSLATE_PRESETS.find((p) => p.providerKind === 'deterministic_eval');
    if (!evalPreset) return;
    const current = usePreferencesStore.getState().translateProfile;
    const nextProfile: TranslateProfile = {
      ...current,
      providerKind: evalPreset.providerKind,
      apiBaseUrl: evalPreset.apiBaseUrl,
      model: evalPreset.model,
    };
    usePreferencesStore.getState().setTranslateProfile(nextProfile);
    void runSelectionTranslation(true, nextProfile);
  }, [runSelectionTranslation]);

  const handleCopyTranslation = useCallback(async () => {
    if (!translation.text) return;
    try {
      await navigator.clipboard.writeText(translation.text);
      setCopiedTranslation(true);
      useOverlayStore.getState().showToast(t('common.copied'));
      window.setTimeout(() => setCopiedTranslation(false), 1500);
    } catch {
      useOverlayStore.getState().showToast(t('copy.failed'));
    }
  }, [t, translation.text]);

  const handleExplain = useCallback(() => {
    if (!active) return;
    const firstPage = active.pages[0];
    if (!firstPage) return;
    const { contextLines, glossaryTerms } = buildSelectionContext(tabId, active, glossaryMap);
    const request: ExplainTargetRequest = {
      kind: 'selection',
      title: truncateTitle(active.cleanText),
      text: active.cleanText,
      pageNumber: firstPage.pageNumber,
      anchorRect: firstPage.rects[0],
      paperHash: paperHash ?? '',
      paperTitle,
      contextLines,
      glossaryTerms,
    };
    if (onExplain) {
      onExplain(request);
    } else {
      useOverlayStore.getState().setExplainRequest(request);
    }
    dismiss();
  }, [active, dismiss, glossaryMap, onExplain, paperHash, paperTitle, tabId]);

  const handlePinSelection = useCallback(() => {
    if (!active || !onPinSelection) return;
    const firstPage = active.pages[0];
    if (!firstPage) return;
    onPinSelection({
      text: active.cleanText,
      pageNumber: firstPage.pageNumber,
      rect: firstPage.rects[0],
    });
    window.getSelection()?.removeAllRanges();
    dismiss();
  }, [active, dismiss, onPinSelection]);

  const handleNoteSubmit = (event: FormEvent) => {
    event.preventDefault();
    commitHighlight(noteColor, noteDraft);
  };

  if (!active || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={toolbarRef}
      data-selection-toolbar
      role="toolbar"
      aria-label={t('selection.actions')}
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(event) => {
        // Keep the PDF text selection intact when clicking toolbar buttons, while allowing text selection inside inputs and translated text
        if (event.target instanceof Element && event.target.closest('button')) {
          event.preventDefault();
        }
      }}
      className="animate-fade-in-up fixed z-50 max-w-[min(36rem,calc(100vw-24px))] rounded-xl border border-[color:var(--hairline-strong)] bg-[var(--surface-elevated)] text-paper-ink shadow-[var(--card-shadow-hover)] backdrop-blur-[18px]"
    >
      <div className="flex flex-wrap items-center gap-1 px-2 py-1.5">
        <div
          className="flex shrink-0 items-center gap-1 pr-1"
          role="group"
          aria-label={t('highlight.colors')}
        >
          {HIGHLIGHT_PALETTE.map((spec) => (
            <button
              key={spec.color}
              type="button"
              data-ink={spec.color}
              aria-label={t(spec.labelKey)}
              title={t(spec.labelKey)}
              onClick={() => commitHighlight(spec.color)}
              className="highlight-swatch h-5 w-5 rounded-full transition-transform hover:scale-110 focus-visible:scale-110"
            />
          ))}
        </div>

        <span className="h-4 w-px shrink-0 bg-[var(--hairline-strong)]" aria-hidden="true" />

        <button
          type="button"
          aria-pressed={noteOpen}
          title={t('selection.addNote')}
          onClick={() => setNoteOpen((open) => !open)}
          className={clsx(
            'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium transition-colors',
            noteOpen
              ? 'bg-[var(--amber-soft)] text-paper-goldtext'
              : 'text-paper-ink hover:bg-[var(--hover-wash)]',
          )}
        >
          <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" />
          <span className="sr-only sm:not-sr-only">{t('highlight.note')}</span>
        </button>

        <button
          type="button"
          title={t('copy.clean')}
          onClick={() => void handleCleanCopy()}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
        >
          <Copy className="h-3.5 w-3.5 shrink-0" />
          <span>{t('copy.clean')}</span>
        </button>

        {onPinSelection && (
          <button
            type="button"
            data-selection-pin="true"
            title={t('canvas.pinToCanvas')}
            onClick={handlePinSelection}
            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium text-paper-ink transition-colors hover:bg-[var(--amber-soft)] hover:text-paper-goldtext"
          >
            <Pin className="h-3.5 w-3.5 shrink-0 text-paper-gold" />
            <span>{t('common.pin')}</span>
          </button>
        )}

        <button
          type="button"
          aria-expanded={translation.open && !translation.collapsed}
          title={t('translate.selection')}
          onClick={() => {
            if (translation.open && !translation.loading && translation.text) {
              setTranslation((prev) => ({ ...prev, collapsed: !prev.collapsed }));
            } else {
              void runSelectionTranslation(false);
            }
          }}
          className={clsx(
            'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium transition-colors',
            translation.open
              ? 'bg-[var(--amber-soft)] text-paper-goldtext'
              : 'text-paper-ink hover:bg-[var(--hover-wash)]',
          )}
        >
          {translation.loading ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-paper-gold" />
          ) : (
            <Languages className="h-3.5 w-3.5 shrink-0" />
          )}
          <span>{t('translate.action')}</span>
        </button>

        <button
          type="button"
          title={t('selection.explain')}
          onClick={handleExplain}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-medium text-paper-goldtext transition-colors hover:bg-[var(--amber-soft)]"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-paper-gold" />
          <span>{t('selection.explain')}</span>
        </button>
      </div>

      {noteOpen && (
        <form
          onSubmit={handleNoteSubmit}
          className="border-t border-[color:var(--hairline)] bg-[var(--hover-wash)] p-2.5"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-paper-muted">
              {t('selection.addNote')}
            </span>
            <div className="flex items-center gap-1" role="group" aria-label={t('highlight.colors')}>
              {HIGHLIGHT_PALETTE.map((spec) => (
                <button
                  key={spec.color}
                  type="button"
                  data-ink={spec.color}
                  aria-label={t(spec.labelKey)}
                  aria-pressed={noteColor === spec.color}
                  onClick={() => setNoteColor(spec.color)}
                  className={clsx(
                    'highlight-swatch flex h-4 w-4 items-center justify-center rounded-full transition',
                    noteColor === spec.color &&
                      'ring-2 ring-paper-ink ring-offset-1 ring-offset-paper-card',
                  )}
                >
                  {noteColor === spec.color && <Check className="h-2.5 w-2.5 text-paper-ink" />}
                </button>
              ))}
            </div>
          </div>
          <textarea
            autoFocus
            rows={2}
            value={noteDraft}
            onChange={(event) => setNoteDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                commitHighlight(noteColor, noteDraft);
              }
            }}
            placeholder={t('selection.notePlaceholder')}
            className="w-full resize-none rounded-lg border border-[color:var(--hairline-strong)] bg-paper-card/85 px-2.5 py-1.5 text-xs text-paper-ink outline-none placeholder:text-paper-muted focus:border-[color:var(--amber-line)]"
          />
          <div className="mt-1.5 flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setNoteOpen(false)}
              className="rounded-md px-2 py-1 text-[11px] text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="rounded-md bg-amber-700 px-2.5 py-1 text-[11px] font-medium text-[#fffaf2] transition-colors hover:bg-amber-800"
            >
              {t('highlight.save')}
            </button>
          </div>
        </form>
      )}

      {translation.open && (
        <div className="border-t border-[color:var(--hairline)] bg-[var(--hover-wash)]">
          <div className="flex items-center gap-1.5 px-2.5 py-1.5">
            <span className="text-[11px] font-medium text-paper-muted">
              {t('selection.translatedResult')}
            </span>
            <div className="ml-auto flex items-center gap-0.5">
              {translation.text && (
                <button
                  type="button"
                  onClick={() => void handleCopyTranslation()}
                  title={t('translate.copy')}
                  aria-label={t('translate.copy')}
                  className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
                >
                  {copiedTranslation ? (
                    <Check className="h-3.5 w-3.5 text-paper-gold" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </button>
              )}
              <button
                type="button"
                disabled={translation.loading}
                onClick={() => void runSelectionTranslation(true)}
                title={t('remote.retry')}
                aria-label={t('remote.retry')}
                className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink disabled:opacity-40"
              >
                <RotateCw className={clsx('h-3.5 w-3.5', translation.loading && 'animate-spin')} />
              </button>
              <button
                type="button"
                onClick={() =>
                  setTranslation((prev) => ({ ...prev, collapsed: !prev.collapsed }))
                }
                title={translation.collapsed ? t('common.expand') : t('common.collapse')}
                aria-label={translation.collapsed ? t('common.expand') : t('common.collapse')}
                className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                {translation.collapsed ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronUp className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setTranslation(INITIAL_TRANSLATION)}
                title={t('common.close')}
                aria-label={t('common.close')}
                className="rounded-md p-1 text-paper-muted transition-colors hover:bg-[var(--hover-wash)] hover:text-paper-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {!translation.collapsed && (
            <div className="max-h-48 overflow-y-auto px-2.5 pb-2.5 text-xs leading-relaxed">
              {translation.loading && (
                <div className="flex items-center gap-2 py-1 text-paper-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-paper-gold" />
                  <span>{t('translate.busy')}</span>
                </div>
              )}

              {!translation.loading && translation.error && (
                <div className="space-y-2 rounded-lg border border-[color:var(--hairline)] bg-paper-card/85 p-2.5">
                  <p className="text-[11px] text-paper-muted">{translation.error}</p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        useOverlayStore.getState().setTranslateSettingsOpen(true);
                        dismiss();
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[color:var(--hairline-strong)] px-2 py-1 text-[11px] font-medium text-paper-ink transition-colors hover:bg-[var(--hover-wash)]"
                    >
                      <Settings className="h-3 w-3" />
                      {t('translate.settings')}
                    </button>
                    {translation.needsConfig && (
                      <button
                        type="button"
                        onClick={handleEnableOfflinePreview}
                        className="inline-flex items-center gap-1 rounded-md border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
                      >
                        {t('translate.evalPreviewEnable')}
                      </button>
                    )}
                    {!translation.needsConfig && (
                      <button
                        type="button"
                        onClick={() => void runSelectionTranslation(true)}
                        className="inline-flex items-center gap-1 rounded-md border border-[color:var(--amber-line)] bg-[var(--amber-soft)] px-2 py-1 text-[11px] font-medium text-paper-goldtext transition-colors hover:bg-[rgb(var(--paper-gold-rgb)/18%)]"
                      >
                        <RotateCw className="h-3 w-3" />
                        {t('remote.retry')}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {!translation.loading && translation.text && (
                <p className="select-text whitespace-pre-wrap rounded-lg border border-[color:var(--hairline)] bg-paper-card/85 p-2.5 font-serif text-xs leading-relaxed text-paper-ink">
                  {translation.text}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
