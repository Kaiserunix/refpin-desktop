import type { Highlight } from '../../types/paper';

export interface HighlightPopoverProps {
  highlight: Highlight | null;
  anchorEl: HTMLElement | null;
  onSave: (id: string, color: Highlight['color'], note?: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

export function HighlightPopover(_props: HighlightPopoverProps) {
  return null;
}
