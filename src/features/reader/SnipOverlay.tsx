import type { NormalizedRect } from '../../types/paper';

export interface SnipOverlayProps {
  active: boolean;
  pageNumber?: number;
  onSnip: (pageNumber: number, rect: NormalizedRect) => void;
  onCancel: () => void;
}

export function SnipOverlay(_props: SnipOverlayProps) {
  return null;
}
