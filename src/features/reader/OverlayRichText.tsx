import { Fragment } from 'react';
import clsx from 'clsx';
import { useI18n } from '../../i18n';
import type { GlossaryMention, NormalizedRect, ReaderMention, RichSegment } from '../../types/paper';

export interface OverlayRichTextProps {
  text: string;
  segments?: RichSegment[];
  onMentionHover?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onMentionLeave?: () => void;
  onMentionClick?: (mention: ReaderMention, anchor: HTMLElement) => void;
  className?: string;
}

const ZERO_RECT: NormalizedRect = { x: 0, y: 0, width: 0, height: 0 };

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
          return (
            <ruby key={idx} data-segment-kind="ruby">
              {seg.text}
              <rp>(</rp>
              <rt>{seg.ruby}</rt>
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
        const tooltip = seg.entry ? `${seg.entry.term}: ${seg.entry.expansion}` : undefined;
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
            className="overlay-glossary-chip"
          >
            {label}
          </button>
        );
      })}
    </span>
  );
}
