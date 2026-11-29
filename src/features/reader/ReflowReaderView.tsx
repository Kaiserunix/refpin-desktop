import { forwardRef, useImperativeHandle } from 'react';
import type { PaperTabSession, RubyTermMode, TermLookupPayload } from '../../domain/desktop';
import type { DesktopTranslationController } from '../../services/useDesktopTranslation';
import type { NormalizedRect, PaperAsset, ReaderMention } from '../../types/paper';

export interface ReflowReaderHandle {
  scrollToPage: (pageNumber: number, rect?: NormalizedRect) => void;
}

export interface ReflowReaderViewProps {
  tab: PaperTabSession;
  translation: DesktopTranslationController;
  rubyTermMode: RubyTermMode;
  onPageChange: (page: number) => void;
  onLocateInPdf: (page: number, rect?: NormalizedRect) => void;
  onPinAsset: (asset: PaperAsset) => void;
  onExplainAsset: (asset: PaperAsset) => void;
  onOpenSettings: () => void;
  onMentionHover: (mention: ReaderMention, el: HTMLElement) => void;
  onMentionLeave: () => void;
  onMentionClick: (mention: ReaderMention, el: HTMLElement) => void;
  onTermClick: (payload: TermLookupPayload, el: HTMLElement) => void;
}

export const ReflowReaderView = forwardRef<ReflowReaderHandle, ReflowReaderViewProps>(
  function ReflowReaderView({ tab }, ref) {
    useImperativeHandle(
      ref,
      () => ({
        scrollToPage: () => {},
      }),
      [],
    );

    return (
      <div
        data-reader-root
        data-reader-page={tab.currentPage}
        className="flex h-full w-full flex-col overflow-auto bg-paper-bg"
      />
    );
  },
);
