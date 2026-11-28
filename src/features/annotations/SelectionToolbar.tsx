import type { RefObject } from 'react';
import type { ExplainTargetRequest } from '../../domain/desktop';
import type { GlossaryEntry, Highlight, HighlightSelection } from '../../types/paper';

export interface SelectionToolbarProps {
  tabId: string;
  paperHash: string | null;
  paperTitle: string;
  containerRef: RefObject<HTMLElement | null>;
  glossaryMap?: Record<string, GlossaryEntry>;
  onHighlight?: (pages: HighlightSelection[], color: Highlight['color'], note?: string) => void;
  onExplain?: (request: ExplainTargetRequest) => void;
}

export function SelectionToolbar(_props: SelectionToolbarProps) {
  return null;
}
