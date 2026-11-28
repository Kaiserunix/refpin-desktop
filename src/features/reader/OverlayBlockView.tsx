import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import type { GlossaryMention, InlineCitation, ReaderMention } from '../../types/paper';
import { OverlayRichText } from './OverlayRichText';

export interface OverlayBlockViewProps {
  block: TranslatedBlock;
  pageWidth: number;
  pageHeight: number;
  citations: InlineCitation[];
  glossaryMentions?: GlossaryMention[];
  peekOriginal?: boolean;
  onMentionHover?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onMentionLeave?: () => void;
  onMentionClick?: (mention: ReaderMention, anchor: HTMLElement) => void;
  onRetry?: (pageNumber: number, blockId: string) => void;
}

export function OverlayBlockView({
  block,
  pageWidth,
  pageHeight,
  onMentionHover,
  onMentionLeave,
  onMentionClick,
}: OverlayBlockViewProps) {
  const slot = block.safeSlotRect ?? block.rect;
  return (
    <div
      style={{
        left: `${slot.x * pageWidth}px`,
        top: `${slot.y * pageHeight}px`,
        width: `${slot.width * pageWidth}px`,
        minHeight: `${slot.height * pageHeight}px`,
      }}
      className="pointer-events-auto absolute bg-paper-card text-paper-ink"
    >
      <OverlayRichText
        text={block.translated ?? block.text}
        segments={block.segments}
        onMentionHover={onMentionHover}
        onMentionLeave={onMentionLeave}
        onMentionClick={onMentionClick}
      />
    </div>
  );
}
