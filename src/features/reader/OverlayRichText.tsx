import { Fragment } from 'react';
import clsx from 'clsx';
import type { RubyTermMode, TermLookupPayload } from '../../domain/desktop';
import { useI18n } from '../../i18n';
import type { GlossaryMention, NormalizedRect, ReaderMention, RichSegment } from '../../types/paper';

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

export function OverlayRichText({
  text,
  segments,
  onMentionHover,
  onMentionLeave,
  onMentionClick,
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
          const validRuby = canRenderRuby(seg.text, seg.ruby) ? seg.ruby.trim() : null;
          const isGlossaryLinked = Boolean(seg.entry || seg.mention);

          if (isGlossaryLinked) {
            const mention = resolveRubyGlossaryMention(seg, idx);
            const tooltip = seg.entry?.expansion
              ? validRuby
                ? `${seg.text} (${validRuby}) — ${seg.entry.expansion}`
                : `${seg.entry.term}: ${seg.entry.expansion}`
              : validRuby
                ? `${seg.text} · ${validRuby}`
                : undefined;

            return (
              <button
                key={idx}
                type="button"
                data-segment-kind="ruby"
                title={tooltip}
                aria-label={t('peek.showDefinition', { name: seg.text })}
                onPointerEnter={(e) => onMentionHover?.(mention, e.currentTarget)}
                onPointerLeave={() => onMentionLeave?.()}
                onFocus={(e) => onMentionHover?.(mention, e.currentTarget)}
                onBlur={() => onMentionLeave?.()}
                onClick={(e) => {
                  e.stopPropagation();
                  onMentionClick?.(mention, e.currentTarget);
                }}
                className="overlay-ruby-btn"
              >
                {validRuby ? (
                  <ruby className="overlay-ruby-term">
                    {seg.text}
                    <rp>(</rp>
                    <rt className="overlay-ruby-rt">{validRuby}</rt>
                    <rp>)</rp>
                  </ruby>
                ) : (
                  seg.text
                )}
              </button>
            );
          }

          if (!validRuby) {
            return <Fragment key={idx}>{seg.text}</Fragment>;
          }

          return (
            <ruby
              key={idx}
              data-segment-kind="ruby"
              title={`${seg.text} · ${validRuby}`}
              className="overlay-ruby-term"
            >
              {seg.text}
              <rp>(</rp>
              <rt className="overlay-ruby-rt">{validRuby}</rt>
              <rp>)</rp>
            </ruby>
          );
        }

        if (seg.kind === 'math') {
          return (
            <span
              key={idx}
              data-segment-kind="math"
              className={clsx(
                'overlay-math-span',
                seg.text.length <= 14 && 'whitespace-nowrap',
              )}
            >
              {seg.text}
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
        const validRuby = canRenderRuby(label, seg.ruby) ? seg.ruby.trim() : null;
        const tooltip = seg.entry
          ? validRuby
            ? `${label} (${validRuby}) — ${seg.entry.expansion}`
            : `${seg.entry.term}: ${seg.entry.expansion}`
          : validRuby
            ? `${label} · ${validRuby}`
            : undefined;
        return (
          <button
            key={idx}
            type="button"
            data-segment-kind="glossary"
            title={tooltip}
            aria-label={t('peek.showDefinition', { name: label })}
            onPointerEnter={(e) => onMentionHover?.(mention, e.currentTarget)}
            onPointerLeave={() => onMentionLeave?.()}
            onFocus={(e) => onMentionHover?.(mention, e.currentTarget)}
            onBlur={() => onMentionLeave?.()}
            onClick={(e) => {
              e.stopPropagation();
              onMentionClick?.(mention, e.currentTarget);
            }}
            className={validRuby ? 'overlay-glossary-chip overlay-ruby-btn' : 'overlay-glossary-chip'}
          >
            {validRuby ? (
              <ruby className="overlay-ruby-term">
                {label}
                <rp>(</rp>
                <rt className="overlay-ruby-rt">{validRuby}</rt>
                <rp>)</rp>
              </ruby>
            ) : (
              label
            )}
          </button>
        );
      })}
    </span>
  );
}
