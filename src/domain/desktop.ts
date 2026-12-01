import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasPortSide,
  CanvasScope,
  CanvasViewportState,
  CitationBacklink,
  GlossaryEntry,
  GlossaryMention,
  Highlight,
  InlineCitation,
  JumpPosition,
  NormalizedRect,
  OutlineItem,
  PageLayoutZones,
  PaperAsset,
  PersistedPinnedItem,
  PinnedItem,
  ReferenceEntry,
  RefRange,
  WorkspaceStage,
} from '../types/paper';

export type {
  CanvasEdge,
  CanvasGroup,
  CanvasPortSide,
  CanvasScope,
  CanvasViewportState,
  WorkspaceStage,
};

export type Theme = 'light' | 'sepia' | 'dark';
export type WindowChromeStyle = 'windows' | 'mac';
export type DrawerSection = 'assets' | 'outline' | 'glossary' | 'highlights';
export type TranslateViewMode = 'off' | 'overlay' | 'reader' | 'split';
export type TranslateTargetLang = 'zh-CN' | 'en';
export type TranslateProviderKind = 'openai_compat' | 'ollama' | 'deterministic_eval';
export type RubyTermMode = 'smart' | 'underline' | 'all' | 'off';
export type RightSidebarTab = 'terms' | 'pins';
export type ReaderSourceMode = 'translated' | 'bilingual';
export type SettingsSectionTab = 'translation' | 'layout' | 'search' | 'sync';
export type LayoutEngineKind = 'builtin' | 'local_onnx' | 'external_api';
export type ExternalParserPreset = 'mineru' | 'babeldoc' | 'docling' | 'custom';
export type CloudSyncMode = 'off' | 'folder' | 'webdav' | 's3';
export type CredentialSlot =
  | 'openalex_api_key'
  | 's3_access_key_id'
  | 's3_secret_access_key'
  | 'proxy_username'
  | 'proxy_password'
  | 'embedding_api_key'
  | 'llm_api_key'
  | 'external_parser_token'
  | 'webdav_password'
  | 'sync_e2e_passphrase'
  | 'semantic_scholar_api_key';

export interface CredentialStatus {
  llmApiKey: boolean;
  externalParserToken: boolean;
  webdavPassword: boolean;
  syncE2ePassphrase: boolean;
  semanticScholarApiKey?: boolean;
}

export type ScholarSource = 'openalex' | 'semantic_scholar' | 'arxiv' | 'crossref' | 'unpaywall';
export type ScholarSortMode = 'relevance' | 'citations' | 'newest';
export type ScholarSearchMode = 'auto' | 'keywords' | 'doi';

export interface ScholarSearchRequest {
  query: string;
  mode?: ScholarSearchMode;
  sort?: ScholarSortMode;
  limit?: number;
  contactEmail?: string;
}

export interface ScholarPaperHit {
  id: string;
  title: string;
  authors: string[];
  year?: number | null;
  venue?: string | null;
  citedByCount?: number | null;
  doi?: string | null;
  arxivId?: string | null;
  openAccessPdfUrl?: string | null;
  landingUrl?: string | null;
  abstractSnippet?: string | null;
  bibtex: string;
  sources: ScholarSource[];
  relevanceScore: number;
}

export interface ScholarSourceStatus {
  source: ScholarSource;
  ok: boolean;
  hitCount: number;
  rateLimited: boolean;
  error?: string | null;
}

export interface ScholarSearchResponse {
  query: string;
  mode: ScholarSearchMode;
  hits: ScholarPaperHit[];
  sourceStatuses: ScholarSourceStatus[];
  fromCache: boolean;
  elapsedMs: number;
}

export interface ScholarOaResolution {
  doi: string;
  openAccessPdfUrl?: string | null;
  landingUrl?: string | null;
  source?: ScholarSource | null;
  isOa: boolean;
  fromCache: boolean;
}

export interface AcademicSearchConfig {
  enabled: boolean;
  contactEmail: string;
  ezproxyPrefix: string;
  semanticScholarApiKey: string;
}

export const DEFAULT_ACADEMIC_SEARCH_CONFIG: AcademicSearchConfig = {
  enabled: true,
  contactEmail: '',
  ezproxyPrefix: '',
  semanticScholarApiKey: '',
};

export type AcademicDomain = 'nlp' | 'cv' | 'physics' | 'ee_power' | 'econ_finance' | 'bio_pharma' | 'math' | 'general';
export interface DomainCandidate { domain: AcademicDomain; confidence: number }
export interface GlossaryTerm {
  term: string;
  translation: string;
  domain: AcademicDomain | null;
  layer: 'paper' | 'user' | 'standard' | 'llm';
  locked: boolean;
  alternatives: { domain: AcademicDomain; translation: string }[];
}
export interface DomainTermKey { domain: AcademicDomain; srcLang: string; dstLang: string }
export interface DomainTerm extends DomainTermKey {
  norm: string; term: string; translation: string; layer: 'standard' | 'user'; locked: boolean; updatedAt: number;
}
export type GlossarySyncStatus = 'updated' | 'up_to_date' | 'source_unavailable' | 'offline' | 'invalid_source';

export interface GlossarySyncReport {
  status: GlossarySyncStatus;
  updatedDomains: AcademicDomain[];
  totalTerms: number;
  checkedAt: number;
  packs: GlossaryPack[];
  detail?: string | null;
}

export interface GlossaryPack {
  domain: AcademicDomain; version: string; sha256: string; sourceUrl: string | null; termCount: number; installedAt: number;
}
export interface TranslationCacheKey { paperHash: string; providerKey: string; model: string; targetLang: string }
export interface TranslationDraft { blockHash: string; translatedText: string; encodedText: string }
export interface TranslationRecord {
  translatedText: string;
  encodedText: string | null;
  stage: 'draft' | 'polished';
  glossaryFingerprint: string;
  baseHash: string;
  reviewedAt: number | null;
}

export interface PaperTermRecord {
  origin?: 'legacy' | 'user' | 'llm';
  paperHash: string;
  term: string;
  translation: string;
  locked: boolean;
  updatedAt: number;
}

export interface FullTextSearchHit {
  assetId?: string | null;
  paperHash: string;
  fileName: string;
  sourceKind: string;
  pageNumber?: number | null;
  snippet: string;
}

export interface SyncReport {
  syncedAt: number;
  papersMerged: number;
  termsMerged: number;
  translationsMerged: number;
  conflictsResolved: number;
  remoteEtag?: string | null;
}

export interface PdfCacheStats {
  fileCount: number;
  totalBytes: number;
  maxBytes: number;
}

export interface LayoutModelProgress {
  modelId: string;
  phase: 'downloading' | 'verifying' | 'ready' | 'cancelled' | 'error';
  downloadedBytes: number;
  totalBytes: number;
  message: string;
}
export interface LayoutModelStatus {
  legacyFile: boolean;
  model: { id: string; name: string; sizeBytes: number; expectedSha256: string };
  status: 'not_installed' | 'installed' | 'downloading' | 'verifying' | 'error';
  localPath: string;
  localBytes: number;
  sha256: string | null;
  runtimeReady: boolean;
  onnxRuntimeCompiled: boolean;
  progress: LayoutModelProgress | null;
}
export interface LayoutCacheKey {
  paperHash: string;
  pageNumber: number;
  parserKey: string;
  renderFingerprint: string;
}
export type LayoutPriority = 'visible' | 'adjacent' | 'background';

export interface LayoutParserStatus {
  onnxCompiled: boolean;
  onnxModelReady: boolean;
  modelPath: string;
  modelSha256?: string | null;
}

export type VisualZoneKind =
  | 'figure'
  | 'chart'
  | 'table'
  | 'equation'
  | 'algorithm'
  | 'heading'
  | 'body'
  | 'caption'
  | 'footnote';

export interface ParsedLayoutZone {
  kind: VisualZoneKind;
  rect: NormalizedRect;
  confidence: number;
  text?: string | null;
}

export interface ParsedPageLayout {
  paperHash: string;
  pageNumber: number;
  engine: LayoutEngineKind;
  zones: ParsedLayoutZone[];
  engineVersion?: string;
  elapsedMs?: number;
}

export interface ParsePageLayoutMeta {
  config: Omit<LayoutParserConfig, 'externalApiKey'>;
  paperHash: string;
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
}

export interface WindowDragDropEvent {
  type: 'enter' | 'over' | 'drop' | 'leave';
  position?: { x: number; y: number };
  paths?: string[];
}

export interface LayoutParserConfig {
  modelMirrorUrl?: string;
  modelSha256?: string;
  engine: LayoutEngineKind;
  onnxModelReady: boolean;
  externalPreset: ExternalParserPreset;
  externalEndpoint: string;
  externalApiKey: string;
  autoSuggestComplexPages: boolean;
}

export const DEFAULT_LAYOUT_PARSER_CONFIG: LayoutParserConfig = {
  engine: 'builtin',
  onnxModelReady: false,
  externalPreset: 'mineru',
  externalEndpoint: 'http://127.0.0.1:8000',
  externalApiKey: '',
  autoSuggestComplexPages: true,
};

export interface S3Config {
  endpoint: string;
  bucket: string;
  region: string;
  prefix: string;
  pathStyle: boolean;
}
export interface ReferenceQuery {
  title: string;
  doi?: string;
  arxivId?: string;
}
export interface LibraryConfig {
  zoteroDirectory: string | null;
  watchedFolders: string[];
}
export interface LibraryPdf {
  source: 'zotero' | 'folder';
  path: string;
  filename: string;
  title: string;
  authors: string[];
  year: string | null;
  doi: string | null;
  size: number;
  modifiedAt: number;
}
export interface ProxyConfig {
  mode: 'system' | 'none' | 'manual';
  url: string;
}
export interface DownloadProgress {
  requestId: string;
  url: string;
  downloadedBytes: number;
  totalBytes: number | null;
  phase: 'downloading' | 'fallback' | 'completed' | 'cancelled' | 'error';
  sourceLabel: string;
}
export interface CloudSyncConfig {
  autoSync?: boolean;
  s3?: S3Config;
  mode: CloudSyncMode;
  folderPath: string;
  webdavUrl: string;
  webdavUsername: string;
  webdavPassword: string;
  encryptE2e: boolean;
  syncNotes: boolean;
  syncTranslations: boolean;
  syncPdfCache: boolean;
  lastSyncedAt: number | null;
}

export const DEFAULT_CLOUD_SYNC_CONFIG: CloudSyncConfig = {
  mode: 'off',
  autoSync: false,
  s3: { endpoint: '', bucket: '', region: 'auto', prefix: '', pathStyle: true },
  folderPath: '',
  webdavUrl: '',
  webdavUsername: '',
  webdavPassword: '',
  encryptE2e: false,
  syncNotes: true,
  syncTranslations: true,
  syncPdfCache: false,
  lastSyncedAt: null,
};

export interface TermLookupPayload {
  /** Stable dedup key for history trail (e.g. `id:scaled-dot-product-attention`, `gloss:MHA`, `sym:d_k`) */
  key: string;
  sourceKind: 'lexicon' | 'glossary' | 'math';
  termId?: string;
  zh: string;
  en: string;
  symbol?: string;
  glossaryEntry?: GlossaryEntry;
  sourcePage: number;
  sourceRect?: NormalizedRect;
  sourceBlockId?: string;
  sourceBlockText?: string;
  translatedBlockText?: string;
}

export interface TranslateProfile {
  providerKind: TranslateProviderKind;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  targetLang: TranslateTargetLang;
  concurrency: number;
  useGlossaryPrompt: boolean;
  polishMode?: 'off' | 'fast' | 'strong';
  streamingTranslationEnabled?: boolean;
  glossaryPackMirrorUrl?: string;
  glossaryAutoUpdate?: boolean;
  stressFactor?: number;
  rubyTermMode?: RubyTermMode;
}

export const DEFAULT_TRANSLATE_PROFILE: TranslateProfile = {
  providerKind: 'openai_compat',
  apiBaseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  targetLang: 'zh-CN',
  concurrency: 3,
  polishMode: 'fast',
  streamingTranslationEnabled: true,
  glossaryPackMirrorUrl: '',
  glossaryAutoUpdate: true,
  useGlossaryPrompt: true,
  stressFactor: 1.08,
  rubyTermMode: 'smart',
};

export const TRANSLATE_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    providerKind: 'openai_compat' as TranslateProviderKind,
    apiBaseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'siliconflow',
    label: 'SiliconFlow',
    providerKind: 'openai_compat' as TranslateProviderKind,
    apiBaseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    providerKind: 'ollama' as TranslateProviderKind,
    apiBaseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    providerKind: 'openai_compat' as TranslateProviderKind,
    apiBaseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    id: 'deterministic_eval',
    label: 'Offline Preview',
    providerKind: 'deterministic_eval' as TranslateProviderKind,
    apiBaseUrl: 'http://127.0.0.1/eval',
    model: 'deterministic-eval-v1',
  },
] as const;

export interface RecentPaperRecord {
  paperHash: string;
  filePath?: string | null;
  fileName: string;
  sampleId?: string | null;
  numPages: number;
  lastPage: number;
  lastScrollTop: number;
  scale: number;
  lastOpenedAt: number;
  pinCount: number;
}

export interface PersistedTabDescriptor {
  filePath?: string | null;
  sampleId?: string | null;
  fileName: string;
  paperHash?: string | null;
}

export interface PaperTabSession {
  jobController?: AbortController;
  id: string;
  fileName: string;
  filePath: string | null;
  sampleId: string | null;
  paperHash: string | null;
  pdfDoc: PDFDocumentProxy | null;
  numPages: number;
  currentPage: number;
  scale: number;
  scrollTop: number;

  isOpening: boolean;
  isParsing: boolean;
  parseProgress: number;
  error: string | null;
  isImageOnly: boolean;

  outline: OutlineItem[];
  assetsMap: Record<string, PaperAsset>;
  referencesMap: Record<string, ReferenceEntry>;
  citationsByPage: Record<number, InlineCitation[]>;
  glossaryMap: Record<string, GlossaryEntry>;
  glossaryMentionsByPage: Record<number, GlossaryMention[]>;
  backlinksMap: Record<string, CitationBacklink[]>;
  refRange?: RefRange | null;
  docIsTwoCol?: boolean;
  builtinZonesByPage?: Record<number, PageLayoutZones>;
  zonesByPage?: Record<number, PageLayoutZones>;

  pinnedItems: PinnedItem[];
  highlights: Highlight[];
  jumpHistory: Array<{ origin: JumpPosition; target: JumpPosition }>;
  historyCursor: number;
  historyVisible: boolean;
  activeTermLookup: TermLookupPayload | null;
  termHistory: TermLookupPayload[];
  paperTerms?: PaperTermRecord[];

  canvasStage?: WorkspaceStage;
  canvasRevealed?: boolean;
  canvasViewport?: CanvasViewportState;
  canvasEdges?: CanvasEdge[];
  canvasGroups?: CanvasGroup[];
}

export interface ExplainTargetRequest {
  kind: 'asset' | 'selection' | 'equation' | 'term';
  title: string;
  text: string;
  pageNumber: number;
  anchorRect?: NormalizedRect;
  assetKey?: string;
  paperHash: string;
  paperTitle: string;
  contextLines?: string[];
  glossaryTerms?: GlossaryEntry[];
  termEn?: string;
  termZh?: string;
  sourceBlockText?: string;
  translatedBlockText?: string;
}

export interface LightboxPayload {
  imageUrl: string;
  title: string;
  subtitle?: string;
  pageNumber: number;
}

export interface OllamaModelInfo {
  name: string;
  size?: number;
  modifiedAt?: string;
}

export interface HttpRequestOptions {
  timeoutMs?: number;
  requestId?: string;
  signal?: AbortSignal;
  authSlot?: CredentialSlot;
  headers?: Record<string, string>;
}

export interface SseChunkPayload {
  requestId: string;
  chunk: string;
  done: boolean;
  error?: string;
}

export interface RemotePdfPayload {
  buffer: ArrayBuffer;
  cachedPath: string | null;
}

export interface ArchiveBackupPaper {
  record: RecentPaperRecord;
  pins: PersistedPinnedItem[];
  highlights: Highlight[];
}

export interface ArchiveBackupTranslation {
  paperHash: string;
  providerKey: string;
  model: string;
  targetLang: string;
  blockHash: string;
  translatedText: string;
}

export interface ArchiveBackupPayload {
  version: 1;
  exportedAt: number;
  app: 'refpin-desktop';
  papers: ArchiveBackupPaper[];
  translations?: ArchiveBackupTranslation[];
  preferences?: {
    theme?: Theme;
    windowChromeStyle?: WindowChromeStyle;
    autoSyncEnabled?: boolean;
    readingRulerEnabled?: boolean;
    scholarLookupEnabled?: boolean;
    keepFigureColor?: boolean;
    translateProfile?: Partial<TranslateProfile>;
    layoutParserConfig?: Partial<LayoutParserConfig>;
    cloudSyncConfig?: Partial<CloudSyncConfig>;
  };
  kv?: Record<string, unknown>;
}
