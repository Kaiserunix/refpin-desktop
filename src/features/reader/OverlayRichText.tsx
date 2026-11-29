import { Fragment } from 'react';
import type { RubyTermMode, TermLookupPayload } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import { lookupTermDefinition, resolveTermDisplayStyle } from '../../services/termDefinitions';
import type { GlossaryMention, NormalizedRect, ReaderMention, RichSegment } from '../../types/paper';
import { InlineMath } from './InlineMath';

export interface OverlayRichTextProps {
  text: string;
  segments?: RichSegment[];
  rubyTermMode?: RubyTermMode;
  isHeading?: boolean;
  blockContext?: {
    pageNumber: number;
    blockId?: string;
    rect?: NormalizedRect;
    sourceText?: string;
    translatedText?: string;
  };
  onMentionHover?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onMentionLeave?: () => void;
  onMentionClick?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onTermClick?: (payload: TermLookupPayload, anchor: HTMLElement) => void;
  className?: string;
}

const ZERO_RECT: NormalizedRect = { x: 0, y: 0, width: 0, height: 0 };
const HAS_HAN_RE = /\p{Script=Han}/u;
const HAS_LATIN_RE = /[A-Za-z]/;

function canRenderRuby(base: string, ruby?: string): ruby is string {
  const trimmedBase = base.trim();
  const trimmedRuby = ruby?.trim() ?? '';
  if (!trimmedBase || !trimmedRuby) return false;
  if (!HAS_HAN_RE.test(trimmedBase)) return false;
  if (!HAS_LATIN_RE.test(trimmedRuby)) return false;
  return trimmedBase.toLowerCase() !== trimmedRuby.toLowerCase();
}

function hasActiveTextSelection(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.getSelection()?.toString().trim());
}

function resolveGlossaryMention(
  seg: Extract<RichSegment, { kind: 'glossary' }>,
  index: number,
): GlossaryMention {
  if (seg.mention) return seg.mention;
  return {
    id: `glossary-seg-${seg.term}-${index}`,
    term: seg.term,
    pageNumber: seg.entry?.definedPage ?? 1,
    rect: seg.entry?.definedRect ?? ZERO_RECT,
    rawText: seg.label || seg.term,
  };
}

function resolveRubyGlossaryMention(
  seg: Extract<RichSegment, { kind: 'ruby' }>,
  index: number,
): GlossaryMention {
  if (seg.mention) return seg.mention;
  const term = seg.entry?.term || seg.ruby || seg.text;
  return {
    id: `ruby-glossary-seg-${seg.termId ?? term}-${index}`,
    term,
    pageNumber: seg.entry?.definedPage ?? 1,
    rect: seg.entry?.definedRect ?? ZERO_RECT,
    rawText: seg.text || term,
  };
}

function buildRubyLookupPayload(
  seg: Extract<RichSegment, { kind: 'ruby' }>,
  enText: string,
  blockContext: OverlayRichTextProps['blockContext'],
  fallbackTranslatedText: string,
): TermLookupPayload {
  const trimmedZh = seg.text.trim();
  const trimmedEn = enText.trim() || seg.entry?.expansion || seg.entry?.term || trimmedZh;
  const isGlossaryOnly = Boolean(seg.entry && !seg.termId);
  const key = seg.termId
    ? `id:${seg.termId}`
    : seg.entry?.term
      ? `gloss:${seg.entry.term}`
      : `id:${trimmedEn.toLowerCase().replace(/\s+/g, '-')}`;

  return {
    key,
    sourceKind: isGlossaryOnly ? 'glossary' : 'lexicon',
    termId: seg.termId,
    zh: trimmedZh,
    en: trimmedEn,
    glossaryEntry: seg.entry,
    sourcePage: blockContext?.pageNumber ?? seg.mention?.pageNumber ?? seg.entry?.definedPage ?? 1,
    sourceRect: blockContext?.rect ?? seg.mention?.rect ?? seg.entry?.definedRect,
    sourceBlockId: blockContext?.blockId,
    sourceBlockText: blockContext?.sourceText,
    translatedBlockText: blockContext?.translatedText ?? fallbackTranslatedText,
  };
}

function buildGlossaryLookupPayload(
  seg: Extract<RichSegment, { kind: 'glossary' }>,
  label: string,
  blockContext: OverlayRichTextProps['blockContext'],
  fallbackTranslatedText: string,
): TermLookupPayload {
  const term = (seg.entry?.term || seg.term || label).trim();
  const expansion = (seg.entry?.expansion || seg.ruby || term).trim();
  const isSymbol = seg.entry?.kind === 'symbol';
  const zh = label.trim() || term;
  const en = (seg.ruby?.trim() || expansion || term).trim();

  return {
    key: seg.termId ? `id:${seg.termId}` : `gloss:${term}`,
    sourceKind: 'glossary',
    termId: seg.termId,
    zh,
    en,
    symbol: isSymbol ? term : undefined,
    glossaryEntry: seg.entry,
    sourcePage: blockContext?.pageNumber ?? seg.mention?.pageNumber ?? seg.entry?.definedPage ?? 1,
    sourceRect: blockContext?.rect ?? seg.mention?.rect ?? seg.entry?.definedRect,
    sourceBlockId: blockContext?.blockId,
    sourceBlockText: blockContext?.sourceText,
    translatedBlockText: blockContext?.translatedText ?? fallbackTranslatedText,
  };
}

export function OverlayRichText({
  text,
  segments,
  rubyTermMode = 'smart',
  isHeading = false,
  blockContext,
  onMentionHover,
  onMentionLeave,
  onMentionClick,
  onTermClick,
  className,
}: OverlayRichTextProps) {
  const { t } = useI18n();

  if (!segments?.length) {
    return <span className={className}>{text}</span>;
  }

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (seg.kind === 'text') {
          return <Fragment key={idx}>{seg.text}</Fragment>;
        }

        if (seg.kind === 'ruby') {
          const trimmedRuby = seg.ruby?.trim() ?? '';
          const validRuby = canRenderRuby(seg.text, trimmedRuby) ? trimmedRuby : null;
          const isGlossaryLinked = Boolean(seg.entry || seg.mention);
          const mention = isGlossaryLinked ? resolveRubyGlossaryMention(seg, idx) : undefined;

          const resolvedStyle = resolveTermDisplayStyle({
            baseZh: seg.text,
            enRuby: trimmedRuby,
            mode: rubyTermMode,
            isHeading,
          });

          const tooltip = seg.entry?.expansion
            ? trimmedRuby
              ? `${seg.text} · ${trimmedRuby} — ${seg.entry.expansion}`
              : `${seg.entry.term}: ${seg.entry.expansion}`
            : trimmedRuby
              ? `${seg.text} · ${trimmedRuby}`
              : undefined;

          const handleRubyActivate = (anchor: HTMLElement, rubyLabel: string) => {
            if (onTermClick) {
              onTermClick(buildRubyLookupPayload(seg, rubyLabel, blockContext, text), anchor);
            } else if (mention) {
              onMentionClick?.(mention, anchor);
            }
          };

          if (resolvedStyle === 'none') {
            if (!isGlossaryLinked) {
              return <Fragment key={idx}>{seg.text}</Fragment>;
            }
            return (
              <span
                key={idx}
                role="button"
                tabIndex={0}
                data-segment-kind="ruby"
                data-term-style="underline"
                data-term-id={seg.termId}
                title={tooltip}
                aria-label={t('peek.showDefinition', { name: seg.text })}
                onPointerEnter={(e) => mention && onMentionHover?.(mention, e.currentTarget)}
                onPointerLeave={() => mention && onMentionLeave?.()}
                onFocus={(e) => mention && onMentionHover?.(mention, e.currentTarget)}
                onBlur={() => mention && onMentionLeave?.()}
                onClick={(e) => {
                  if (hasActiveTextSelection()) return;
                  e.stopPropagation();
                  handleRubyActivate(e.currentTarget, trimmedRuby);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (hasActiveTextSelection()) return;
                    e.stopPropagation();
                    handleRubyActivate(e.currentTarget, trimmedRuby);
                  }
                }}
                className="overlay-term-underline"
              >
                {seg.text}
              </span>
            );
          }

          if (resolvedStyle === 'ruby' && validRuby) {
            return (
              <span
                key={idx}
                role="button"
                tabIndex={0}
                data-segment-kind="ruby"
                data-term-style="ruby"
                data-term-id={seg.termId}
                title={tooltip}
                aria-label={t('peek.showDefinition', { name: seg.text })}
                onPointerEnter={(e) => mention && onMentionHover?.(mention, e.currentTarget)}
                onPointerLeave={() => mention && onMentionLeave?.()}
                onFocus={(e) => mention && onMentionHover?.(mention, e.currentTarget)}
                onBlur={() => mention && onMentionLeave?.()}
                onClick={(e) => {
                  if (hasActiveTextSelection()) return;
                  e.stopPropagation();
                  handleRubyActivate(e.currentTarget, validRuby);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (hasActiveTextSelection()) return;
                    e.stopPropagation();
                    handleRubyActivate(e.currentTarget, validRuby);
                  }
                }}
                className="overlay-ruby-btn"
              >
                <ruby className="overlay-ruby-term">
                  {seg.text}
                  <rp>(</rp>
                  <rt className="overlay-ruby-rt">{validRuby}</rt>
                  <rp>)</rp>
                </ruby>
              </span>
            );
          }

          return (
            <span
              key={idx}
              role="button"
              tabIndex={0}
              data-segment-kind="ruby"
              data-term-style="underline"
              data-term-id={seg.termId}
              title={tooltip}
              aria-label={t('peek.showDefinition', { name: seg.text })}
              onPointerEnter={(e) => mention && onMentionHover?.(mention, e.currentTarget)}
              onPointerLeave={() => mention && onMentionLeave?.()}
              onFocus={(e) => mention && onMentionHover?.(mention, e.currentTarget)}
              onBlur={() => mention && onMentionLeave?.()}
              onClick={(e) => {
                if (hasActiveTextSelection()) return;
                e.stopPropagation();
                handleRubyActivate(e.currentTarget, trimmedRuby);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  if (hasActiveTextSelection()) return;
                  e.stopPropagation();
                  handleRubyActivate(e.currentTarget, trimmedRuby);
                }
              }}
              className="overlay-term-underline"
            >
              {seg.text}
            </span>
          );
        }

        if (seg.kind === 'math') {
          return (
            <span
              key={idx}
              data-segment-kind="math"
              data-math-raw={seg.text}
              className="inline"
            >
              <InlineMath
                text={seg.text}
                className={seg.text.length <= 28 ? 'whitespace-nowrap' : undefined}
                interactive={Boolean(onTermClick)}
                onSymbolClick={
                  onTermClick
                    ? (symbol, anchorEl) => {
                        if (hasActiveTextSelection()) return;
                        const norm = symbol.trim() || seg.text.trim();
                        const def = lookupTermDefinition({ symbol: norm, en: norm });
                        onTermClick(
                          {
                            key: `sym:${norm}`,
                            sourceKind: 'math',
                            termId: def?.id,
                            zh: def?.zh ?? norm,
                            en: def?.en ?? norm,
                            symbol: norm,
                            sourcePage: blockContext?.pageNumber ?? 1,
                            sourceRect: blockContext?.rect,
                            sourceBlockId: blockContext?.blockId,
                            sourceBlockText: blockContext?.sourceText,
                            translatedBlockText: blockContext?.translatedText ?? text,
                          },
                          anchorEl,
                        );
                      }
                    : undefined
                }
              />
            </span>
          );
        }

        if (seg.kind === 'citation') {
          const label = seg.label || seg.citation.rawText;
          return (
            <button
              key={idx}
              type="button"
              data-segment-kind="citation"
              aria-label={t('peek.showCitation', { name: label })}
              onPointerEnter={(e) => onMentionHover?.(seg.citation, e.currentTarget)}
              onPointerLeave={() => onMentionLeave?.()}
              onFocus={(e) => onMentionHover?.(seg.citation, e.currentTarget)}
              onBlur={() => onMentionLeave?.()}
              onClick={(e) => {
                if (hasActiveTextSelection()) return;
                e.stopPropagation();
                onMentionClick?.(seg.citation, e.currentTarget);
              }}
              className="overlay-citation-chip font-sans"
            >
              {label}
            </button>
          );
        }

        const mention = resolveGlossaryMention(seg, idx);
        const label = seg.label || seg.term;
        const trimmedRuby = seg.ruby?.trim() ?? '';
        const validRuby = canRenderRuby(label, trimmedRuby) ? trimmedRuby : null;
        const resolvedStyle = resolveTermDisplayStyle({
          baseZh: label,
          enRuby: trimmedRuby || seg.entry?.term || seg.term,
          mode: rubyTermMode,
          isHeading,
        });
        const showRubyRt = resolvedStyle === 'ruby' && Boolean(validRuby);
        const tooltip = seg.entry
          ? validRuby
            ? `${label} · ${validRuby} — ${seg.entry.expansion}`
            : `${seg.entry.term}: ${seg.entry.expansion}`
          : validRuby
            ? `${label} · ${validRuby}`
            : undefined;

        const handleGlossaryActivate = (anchor: HTMLElement) => {
          if (onTermClick) {
            onTermClick(buildGlossaryLookupPayload(seg, label, blockContext, text), anchor);
          } else {
            onMentionClick?.(mention, anchor);
          }
        };

        return (
          <span
            key={idx}
            role="button"
            tabIndex={0}
            data-segment-kind="glossary"
            data-term-style={showRubyRt ? 'ruby' : 'underline'}
            data-term-id={seg.termId}
            title={tooltip}
            aria-label={t('peek.showDefinition', { name: label })}
            onPointerEnter={(e) => onMentionHover?.(mention, e.currentTarget)}
            onPointerLeave={() => onMentionLeave?.()}
            onFocus={(e) => onMentionHover?.(mention, e.currentTarget)}
            onBlur={() => onMentionLeave?.()}
            onClick={(e) => {
              if (hasActiveTextSelection()) return;
              e.stopPropagation();
              handleGlossaryActivate(e.currentTarget);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (hasActiveTextSelection()) return;
                e.stopPropagation();
                handleGlossaryActivate(e.currentTarget);
              }
            }}
            className={
              showRubyRt
                ? 'overlay-glossary-chip overlay-ruby-btn'
                : 'overlay-glossary-chip overlay-term-underline'
            }
          >
            {showRubyRt && validRuby ? (
              <ruby className="overlay-ruby-term">
                {label}
                <rp>(</rp>
                <rt className="overlay-ruby-rt">{validRuby}</rt>
                <rp>)</rp>
              </ruby>
            ) : (
              label
            )}
          </span>
        );
      })}
    </span>
  );
}
