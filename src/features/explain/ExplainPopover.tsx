import type { ExplainTargetRequest } from '../../domain/desktop';

export interface ExplainPopoverProps {
  request?: ExplainTargetRequest | null;
  onClose?: () => void;
  onOpenSettings?: () => void;
}

export function ExplainPopover(_props: ExplainPopoverProps) {
  return null;
}
