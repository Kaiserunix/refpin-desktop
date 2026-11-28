import type { ReaderMention, RichSegment } from '../../types/paper';

export interface OverlayRichTextProps {
  text: string;
  segments?: RichSegment[];
  onMentionHover?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onMentionLeave?: () => void;
  onMentionClick?: (mention: ReaderMention, anchor: HTMLElement) => void;
  className?: string;
}

export function OverlayRichText({ text, segments, className }: OverlayRichTextProps) {
  if (!segments?.length) {
    return <span className={className}>{text}</span>;
  }
  return (
    <span className={className}>
      {segments.map((seg, idx) =>
        seg.kind === 'text' || seg.kind === 'math' ? (
          <span key={idx}>{seg.text}</span>
        ) : (
          <span key={idx}>{seg.label}</span>
        ),
      )}
    </span>
  );
}
