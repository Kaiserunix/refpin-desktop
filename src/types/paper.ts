/**
 * RefPin 共享数据结构契约（成员 A 初始化，双方只读）
 */

export type AssetKind = 'figure' | 'table' | 'equation' | 'algorithm' | 'theorem' | 'section';
export type CitationKind = AssetKind | 'reference';

export interface OutlineItem {
  domAnchorId?: string;
  id: string;
  title: string;
  pageNumber: number | null;
  destY?: number;
  children: OutlineItem[];
}

/** 相对页面左上角的归一化坐标（0~1） */
export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Highlight {
  id: string;
  pageNumber: number;
  rects: NormalizedRect[];
  text: string;
  color: 'amber' | 'green' | 'blue' | 'rose';
  note?: string;
  createdAt: number;
  updatedAt: number;
}

export type HighlightSelection = Pick<Highlight, 'pageNumber' | 'rects' | 'text'>;

/** 正文中的一处引用热区，例如 “Fig. 2”、"[14]" */
export interface InlineCitation {
  id: string;
  kind: CitationKind;
  rawText: string;
  targetKeys: string[];
  pageNumber: number;
  rect: NormalizedRect;
  /** 所在视觉行的基线（归一化 y），用于定位闪行 */
  lineY: number;
  /** PDF 自带内部超链接解析出的目标位置（LaTeX 论文常见） */
  nativeDest?: { pageNumber: number; targetY?: number };
}

export interface GlossaryEntry {
  domAnchorId?: string;
  term: string;
  expansion: string;
  contextSentence: string;
  definedPage: number;
  definedRect: NormalizedRect;
  kind: 'acronym' | 'symbol';
}

export interface GlossaryMention {
  id: string;
  term: string;
  pageNumber: number;
  rect: NormalizedRect;
  rawText: string;
}

export type ReaderMention = InlineCitation | GlossaryMention;

/** 从图表或文献卡片跳回正文中的一次引用 */
export interface CitationBacklink {
  domAnchorId?: string;
  citationId: string;
  pageNumber: number;
  rect: NormalizedRect;
  rawText: string;
}

/** 论文中的一张图 / 一个表 / 一条公式 */
export interface PaperAsset {
  key: string;
  kind: AssetKind;
  label: string;
  caption: string;
  pageNumber: number;
  cropRect: NormalizedRect;
  imageUrl?: string;
}

/** 参考文献条目 */
export interface ReferenceEntry {
  key: string;
  index: number;
  rawText: string;
  title?: string;
  authors?: string;
  year?: string;
  firstAuthorLastName?: string;
  secondAuthorLastName?: string;
  isEtAl?: boolean;
  pageNumber: number;
}

/** 钉板停靠位置 */
export type DockEdge = 'right' | 'left' | 'top' | 'bottom';
export type DockPosition = DockEdge | 'popout';

/** 无极画布连接端口方位 */
export type CanvasPortSide = 't' | 'r' | 'b' | 'l';

/** 无极画布卡片之间的语义连线 */
export interface CanvasEdge {
  id: string;
  fromId: string;
  fromPort: CanvasPortSide;
  toId: string;
  toPort: CanvasPortSide;
  label?: string;
  cross?: boolean;
}

/** 无极画布卡片分组框 */
export interface CanvasGroup {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 无极画布视口平移与缩放状态 */
export interface CanvasViewportState {
  x: number;
  y: number;
  scale: number;
}

/** 三态工作区形态：纯读 / 分屏 / 全屏画布 */
export type WorkspaceStage = 'pure' | 'split' | 'full';

/** 画布作用域：本篇画布 / 跨篇对比桌 */
export type CanvasScope = 'paper' | 'cross';

/** 对照钉板 / 无极画布中的一项 */
export interface PinnedItem {
  id: string;
  kind: CitationKind | 'snip' | 'glossary' | 'note';
  title: string;
  automaticTitle?: boolean;
  subtitle?: string;
  textPreview?: string;
  pageNumber: number;
  imageUrl?: string;
  cropRect?: NormalizedRect;
  /** 首次钉住时的初始裁切区域，用于上扩/下扩后一键还原 */
  originalCropRect?: NormalizedRect;
  /** 首次钉住时的初始裁切图，用于瞬时还原 */
  originalImageUrl?: string;
  previewStatus?: 'restoring' | 'unavailable';
  reference?: ReferenceEntry;
  collapsed?: boolean;
  createdAt: number;
  /** 规范资产键（如 figure:2），用于去重与“已钉”状态标记 */
  assetKey?: string;
  canvasX?: number;
  canvasY?: number;
  canvasWidth?: number;
  canvasZ?: number;
  /** 是否贴屏常驻在画布右上角（平移画布时不跑动） */
  sticky?: boolean;
  groupId?: string;
  /** 画布自由便签正文 */
  noteText?: string;
  /** 跨篇对比时的来源论文标识与标题 */
  paperHash?: string;
  paperTitle?: string;
}

export type PersistedPinnedItem = Pick<
  PinnedItem,
  | 'id'
  | 'kind'
  | 'title'
  | 'automaticTitle'
  | 'subtitle'
  | 'textPreview'
  | 'pageNumber'
  | 'cropRect'
  | 'originalCropRect'
  | 'collapsed'
  | 'reference'
  | 'createdAt'
  | 'assetKey'
  | 'canvasX'
  | 'canvasY'
  | 'canvasWidth'
  | 'canvasZ'
  | 'sticky'
  | 'groupId'
  | 'noteText'
  | 'paperHash'
  | 'paperTitle'
>;

export interface PaperArchive {
  paperHash: string;
  fileName: string;
  sampleId?: string;
  numPages: number;
  lastPage: number;
  lastScrollTop: number;
  scale: number;
  lastOpenedAt: number;
  hasCachedPdf: boolean;
  pinnedItems: PersistedPinnedItem[];
  highlights: Highlight[];
}

/** 跳页前保存的“回来”锚点 */
export type JumpAnchor = {
  fromPage: number;
  fromScrollTop: number;
  fromScrollLeft?: number;
  highlightRect?: NormalizedRect;
  label: string;
} | null;

export interface JumpPosition {
  pageNumber: number;
  scrollTop: number;
  scrollLeft?: number;
  highlightRect?: NormalizedRect;
  label?: string;
}

export interface ReadingStats {
  savedFlips: number;
  savedScrollPx: number;
  peekCount: number;
  pinCount: number;
}

export interface SamplePaperMeta {
  id: string;
  title: string;
  subtitle: string;
  url: string;
  demoStartPage: number;
  badge: string;
}

/** 参考文献正文的精确区间（坐标均为相对页面的归一化值） */
export interface RefRange {
  startPage: number;
  startY: number;
  endPage: number;
  endY: number;
}

export type ProtectedZoneKind =
  | 'figure'
  | 'chart'
  | 'table'
  | 'equation'
  | 'algorithm'
  | 'caption'
  | 'header_footer';

export interface ProtectedZone {
  kind: ProtectedZoneKind;
  rect: NormalizedRect;
  sourceKey?: string;
}

export interface PageLayoutZones {
  pageNumber: number;
  isTwoCol: boolean;
  zones: ProtectedZone[];
  figureRects: NormalizedRect[];
}

/** Page-level uniform typographic scale computed once per page in PdfPageSheet.tsx */
export interface PageTypographyScale {
  bodyFs: number;
  bodyLh: number;
  headingFs: number;
  headingLh: number;
  captionFs: number;
  captionLh: number;
  footnoteFs: number;
  footnoteLh: number;
  medianBodyLinePx: number;
}

export type RichSegment =
  | { kind: 'text'; text: string }
  | {
      kind: 'ruby';
      text: string;
      ruby: string;
      termId?: string;
      displayStyle?: 'ruby' | 'underline' | 'none';
      entry?: GlossaryEntry;
      mention?: GlossaryMention;
    }
  | { kind: 'citation'; citation: InlineCitation; label: string }
  | {
      kind: 'glossary';
      term: string;
      label: string;
      ruby?: string;
      termId?: string;
      displayStyle?: 'ruby' | 'underline' | 'none';
      entry?: GlossaryEntry;
      mention?: GlossaryMention;
    }
  | { kind: 'math'; text: string };
