import type {
  GlossaryEntry,
  Highlight,
  NormalizedRect,
  OutlineItem,
  PaperAsset,
  ReferenceEntry,
} from '../../types/paper';

export interface CommandPaletteAction {
  id: string;
  label: string;
  shortcut?: string;
  run: () => void;
}

export interface CommandPaletteDialogProps {
  open: boolean;
  onClose: () => void;
  assets?: PaperAsset[];
  outline?: OutlineItem[];
  glossary?: GlossaryEntry[];
  references?: ReferenceEntry[];
  highlights?: Highlight[];
  numPages?: number;
  actions?: CommandPaletteAction[];
  onJumpPage?: (pageNumber: number, rect?: NormalizedRect) => void;
  onPinAsset?: (asset: PaperAsset) => void;
  onPinReference?: (ref: ReferenceEntry) => void;
  onPinGlossary?: (entry: GlossaryEntry) => void;
}

export function CommandPaletteDialog(_props: CommandPaletteDialogProps) {
  return null;
}
