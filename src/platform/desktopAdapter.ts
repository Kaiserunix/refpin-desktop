import type {
  CanvasEdge,
  CanvasGroup,
  CanvasViewportState,
  Highlight,
  PersistedPinnedItem,
  PinnedItem,
} from '../types/paper';
import type {
  AcademicDomain, DomainCandidate, DomainTerm, DomainTermKey, GlossaryPack, GlossarySyncReport, GlossaryTerm,
  TranslationCacheKey, TranslationDraft, TranslationRecord,
  ArchiveBackupPayload,
  ArchiveBackupTranslation,
  CloudSyncConfig,
  ReferenceQuery,
  LibraryConfig,
  LibraryPdf,
  ProxyConfig,
  DownloadProgress,
  ScholarPaperHit,
  CredentialSlot,
  CredentialStatus,
  FullTextSearchHit,
  HttpRequestOptions,
  LayoutParserStatus, LayoutModelStatus, LayoutModelProgress, LayoutCacheKey, LayoutPriority,
  PaperTermRecord,
  ParsedPageLayout,
  ParsePageLayoutMeta,
  PdfCacheStats,
  RecentPaperRecord,
  RemotePdfPayload,
  ScholarOaResolution,
  ScholarSearchRequest,
  ScholarSearchResponse,
  SseChunkPayload,
  SyncReport,
  Theme,
  WindowDragDropEvent,
} from '../domain/desktop';
import {
  resolveScholarOaWebFallback,
  searchScholarWebFallback,
} from '../services/academicSearchUtils';

import type { SchedulerConfig, SchedulerRequest, SchedulerStatus, UsageSummary, Citation, RagSource, LibraryAnswer, ModelProfile, IndexStats, UpdateReport } from '../domain/intelligence';

export interface HttpJsonReply {
  status: number;
  ok: boolean;
  body: string;
}

export interface HttpGetJsonReply<T = unknown> {
  status: number;
  ok: boolean;
  data: T | null;
  body: string;
}

export interface LoadedPaperState {
  record: RecentPaperRecord | null;
  pins: PersistedPinnedItem[];
  highlights: Highlight[];
}

export interface IndexedPage {
  pageNumber: number;
  text: string;
}

export interface PageSearchHit {
  paperId: string;
  paperTitle: string;
  pageNumber: number;
  snippet: string;
  score: number;
}

export interface PersistedCanvasState {
  cards?: import('../state/crossCanvasStore').CrossCanvasCard[];
  edges: CanvasEdge[];
  groups: CanvasGroup[];
  viewport?: CanvasViewportState;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export const SSE_CHUNK_EVENT = 'refpin://sse-chunk';

const CACHED_PDF_FRAME_MAGIC = [0x52, 0x50, 0x46, 0x43] as const; // "RPFC"
const FALLBACK_PREFIX = 'refpin.desktop.fallback.';
const TR_INDEX_KEY = 'tr_index';
const inFlightControllers = new Map<string, AbortController>();
let nextRequestSeq = 0;

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

async function currentDesktopWindow() {
  if (!isTauriRuntime()) return;
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  return getCurrentWindow();
}

const syncableCommands = new Set([
  'db_upsert_paper',
  'db_delete_paper',
  'db_save_pins',
  'db_save_highlights',
  'save_canvas',
  'delete_canvas_entities',
  'db_put_translations',
  'db_put_translation_drafts',
  'db_polish_translations',
  'terminology_upsert_domain_term',
  'terminology_delete_domain_term',
  'db_clear_translations',
  'db_put_explanation',
  'db_import_archive',
  'upsert_paper_term',
  'delete_paper_term',
]);

async function tauriInvoke<T>(
  cmd: string,
  args?: Record<string, unknown> | Uint8Array | ArrayBuffer,
  options?: { headers: HeadersInit },
): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  const result = await invoke<T>(cmd, args, options);
  if (syncableCommands.has(cmd)) window.dispatchEvent?.(new Event('refpin-sync-write'));
  return result;
}

interface WriteScope {
  editRevision: number;
  ackedRevision: number;
  queue: Array<() => Promise<void>>;
  running?: Promise<void>;
  failed: boolean;
}
const writeScopes = new Map<string, WriteScope>();

export function hasFailedWrites() {
  return [...writeScopes.values()].some(scope => scope.failed);
}
function drainWrites(key: string, scope: WriteScope): Promise<void> {
  if (scope.running) return scope.running;
  scope.running = Promise.resolve().then(async () => {
    try {
      while (scope.queue.length) {
        // Replay the predecessor before applying any delta computed from it.
        await scope.queue[0]();
        scope.queue.shift();
        scope.ackedRevision++;
      }
    } catch (error) {
      scope.failed = true;
      window.dispatchEvent?.(new Event('refpin-save-status'));
      throw error;
    } finally {
      scope.running = undefined;
      if (scope.ackedRevision === scope.editRevision) {
        writeScopes.delete(key);
        if (scope.failed) window.dispatchEvent?.(new Event('refpin-save-status'));
      }
    }
  });
  return scope.running;
}
function flushScope(key: string) {
  const scope = writeScopes.get(key);
  return scope && drainWrites(key,scope);
}
export async function flushOrderedWrites(): Promise<void> {
  while (writeScopes.size) {
    await Promise.all([...writeScopes].map(([key, scope]) => drainWrites(key, scope)));
  }
}
function orderedWrite(key: string, write: () => Promise<void>): Promise<void> {
  const scope = writeScopes.get(key) ?? {editRevision: 0, ackedRevision: 0, queue: [], failed: false} as WriteScope;
  scope.editRevision++;
  scope.queue.push(write);
  writeScopes.set(key, scope);
  return drainWrites(key, scope);
}
function notePairs(items: {id: string}[]): [string, string][] {
  return items.map(item => [item.id, JSON.stringify(item)]);
}

function createRequestId(): string {
  nextRequestSeq += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${nextRequestSeq}`;
}

function createAbortError(): Error {
  const err = new Error('Request aborted');
  err.name = 'AbortError';
  return err;
}

export function stripPinForStorage(item: PinnedItem): PersistedPinnedItem {
  const {
    id,
    kind,
    title,
    automaticTitle,
    subtitle,
    textPreview,
    pageNumber,
    cropRect,
    originalCropRect,
    collapsed,
    reference,
    createdAt,
    assetKey,
    canvasX,
    canvasY,
    canvasWidth,
    canvasZ,
    sticky,
    groupId,
    noteText,
    paperHash,
    paperTitle,
  } = item;
  return {
    id,
    kind,
    title,
    ...(automaticTitle && { automaticTitle: true }),
    subtitle,
    ...(textPreview !== undefined && { textPreview }),
    pageNumber,
    cropRect,
    originalCropRect,
    collapsed,
    reference,
    createdAt,
    ...(assetKey !== undefined && { assetKey }),
    ...(canvasX !== undefined && { canvasX }),
    ...(canvasY !== undefined && { canvasY }),
    ...(canvasWidth !== undefined && { canvasWidth }),
    ...(canvasZ !== undefined && { canvasZ }),
    ...(sticky !== undefined && { sticky }),
    ...(groupId !== undefined && { groupId }),
    ...(noteText !== undefined && { noteText }),
    ...(paperHash !== undefined && { paperHash }),
    ...(paperTitle !== undefined && { paperTitle }),
  };
}

function normalizeHttpOptions(
  optsOrTimeout?: number | HttpRequestOptions,
  defaultTimeoutMs = 30_000,
): {
  timeoutMs: number;
  requestId?: string;
  signal?: AbortSignal;
  authSlot?: CredentialSlot;
  headers?: Record<string, string>;
} {
  if (typeof optsOrTimeout === 'number') {
    return { timeoutMs: optsOrTimeout };
  }
  return {
    timeoutMs: optsOrTimeout?.timeoutMs ?? defaultTimeoutMs,
    requestId: optsOrTimeout?.requestId,
    signal: optsOrTimeout?.signal,
    authSlot: optsOrTimeout?.authSlot,
    headers: optsOrTimeout?.headers,
  };
}

function createLinkedController(opts: {
  timeoutMs: number;
  requestId?: string;
  signal?: AbortSignal;
}) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  if (opts.requestId) {
    const prev = inFlightControllers.get(opts.requestId);
    if (prev) prev.abort();
    inFlightControllers.set(opts.requestId, controller);
  }
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const cleanup = () => {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
    if (opts.requestId && inFlightControllers.get(opts.requestId) === controller) {
      inFlightControllers.delete(opts.requestId);
    }
  };
  return { controller, cleanup };
}

function parseJsonSafe<T>(body: string): T | null {
  if (!body) return null;
  try {
    return JSON.parse(body) as T;
  } catch {
    return null;
  }
}

export function unpackCachedRemotePdf(raw: unknown): RemotePdfPayload {
  if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
    const bytes =
      raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    if (
      bytes.byteLength >= 8 &&
      bytes[0] === CACHED_PDF_FRAME_MAGIC[0] &&
      bytes[1] === CACHED_PDF_FRAME_MAGIC[1] &&
      bytes[2] === CACHED_PDF_FRAME_MAGIC[2] &&
      bytes[3] === CACHED_PDF_FRAME_MAGIC[3]
    ) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const pathLen = view.getUint32(4, false);
      const payloadOffset = 8 + pathLen;
      if (payloadOffset <= bytes.byteLength) {
        const pathBytes = bytes.subarray(8, payloadOffset);
        const cachedPath = new TextDecoder().decode(pathBytes) || null;
        const pdfCopy = new Uint8Array(bytes.byteLength - payloadOffset);
        pdfCopy.set(bytes.subarray(payloadOffset));
        return { buffer: pdfCopy.buffer, cachedPath };
      }
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return { buffer: copy.buffer, cachedPath: null };
  }

  if (raw && typeof raw === 'object') {
    const obj = raw as {
      cachedPath?: string | null;
      buffer?: ArrayBuffer | Uint8Array;
      bytes?: number[] | Uint8Array;
    };
    const cachedPath = typeof obj.cachedPath === 'string' && obj.cachedPath ? obj.cachedPath : null;
    if (obj.buffer instanceof ArrayBuffer) {
      return { buffer: obj.buffer, cachedPath };
    }
    if (obj.buffer instanceof Uint8Array) {
      const copy = new Uint8Array(obj.buffer.byteLength);
      copy.set(obj.buffer);
      return { buffer: copy.buffer, cachedPath };
    }
    if (obj.bytes instanceof Uint8Array) {
      const copy = new Uint8Array(obj.bytes.byteLength);
      copy.set(obj.bytes);
      return { buffer: copy.buffer, cachedPath };
    }
    if (Array.isArray(obj.bytes)) {
      return { buffer: Uint8Array.from(obj.bytes).buffer, cachedPath };
    }
  }

  throw new Error('Unexpected payload returned by fetch_remote_pdf_cached.');
}

function parseWebSseLine(rawLine: string): { done?: boolean; delta?: string } {
  const line = rawLine.trim();
  if (!line || line.startsWith(':') || line.startsWith('event:') || line.startsWith('id:') || line.startsWith('retry:')) {
    return {};
  }

  const extractJsonDelta = (payload: string, fallbackPlainText: boolean): { done?: boolean; delta?: string } => {
    try {
      const parsed = JSON.parse(payload) as {
        choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
        message?: { content?: string };
        response?: string;
        delta?: { text?: string };
        done?: boolean;
      };
      const delta =
        parsed.choices?.[0]?.delta?.content ??
        parsed.choices?.[0]?.message?.content ??
        parsed.message?.content ??
        parsed.response ??
        parsed.delta?.text;
      if (delta) return { delta };
      if (parsed.done === true) return { done: true };
      return {};
    } catch {
      return fallbackPlainText ? { delta: payload } : {};
    }
  };

  if (line.startsWith('data:')) {
    const payload = line.slice(5).trim();
    if (!payload) return {};
    if (payload === '[DONE]') return { done: true };
    return extractJsonDelta(payload, true);
  }

  if (line.startsWith('{')) {
    return extractJsonDelta(line, false);
  }

  return {};
}

function readLocal<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(FALLBACK_PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocal(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(FALLBACK_PREFIX + key, JSON.stringify(value));
  } catch {
    // Ignore quota errors in browser fallback mode
  }
}

interface TrIndexMeta {
  paperHash: string;
  providerKey: string;
  model: string;
  targetLang: string;
}

function mimeTypeForExportExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'zip':
      return 'application/zip';
    case 'json':
      return 'application/json;charset=utf-8';
    case 'txt':
    case 'bib':
      return 'text/plain;charset=utf-8';
    default:
      return 'text/markdown;charset=utf-8';
  }
}

export const desktopAdapter = {
  isDesktop: isTauriRuntime,
  async setWindowChromeTheme(theme: Theme): Promise<void> {
    if (isTauriRuntime()) await tauriInvoke<void>('window_set_chrome_theme', { theme });
  },
  async minimizeWindow(): Promise<void> {
    await (await currentDesktopWindow())?.minimize();
  },
  async toggleMaximizeWindow(): Promise<void> {
    await (await currentDesktopWindow())?.toggleMaximize();
  },
  async isWindowMaximized(): Promise<boolean> {
    return (await currentDesktopWindow())?.isMaximized() ?? false;
  },
  async startWindowDragging(): Promise<void> {
    await (await currentDesktopWindow())?.startDragging();
  },
  async closeWindow(): Promise<void> {
    await (await currentDesktopWindow())?.close();
  },
  async onWindowResized(cb: () => void): Promise<() => void> {
    return (await currentDesktopWindow())?.onResized(cb) ?? (() => {});
  },
  classifyPaperDomains: (args: { arxivCategory?: string; title: string; abstractText?: string; headings?: string[] }) =>
    tauriInvoke<DomainCandidate[]>('terminology_classify_paper', args),
  async resolveGlossary(args: { paperHash: string; domains: AcademicDomain[]; srcLang: string; dstLang: string }) {
    await Promise.all([flushScope('terms.' + args.paperHash), flushScope('domainTerms')]);
    return tauriInvoke<GlossaryTerm[]>('terminology_resolve_glossary', args);
  },
  async listDomainTerms(key: DomainTermKey) {
    await flushScope('domainTerms');
    return tauriInvoke<DomainTerm[]>('terminology_list_domain_terms', { ...key });
  },
  upsertDomainTerm: (term: DomainTermKey & { term: string; translation: string; locked: boolean }) =>
    orderedWrite('domainTerms', () => tauriInvoke<void>('terminology_upsert_domain_term', { ...term })),
  deleteDomainTerm: (term: DomainTermKey & { term: string }) =>
    orderedWrite('domainTerms', () => tauriInvoke<void>('terminology_delete_domain_term', { ...term })),
  async syncAllPacks(args?: { mirrorUrl?: string }): Promise<GlossarySyncReport> {
    if (!isTauriRuntime()) {
      return { status: 'source_unavailable', updatedDomains: [], totalTerms: 0, checkedAt: Date.now(), packs: [] };
    }
    return tauriInvoke<GlossarySyncReport>('terminology_sync_all_packs', args ?? {});
  },
  listPacks: () => tauriInvoke<GlossaryPack[]>('terminology_list_packs'),
  installPack: (args: { domain: AcademicDomain; mirrorUrl?: string }) => tauriInvoke<GlossaryPack>('terminology_install_pack', args),
  async getTranslationRecords(key: TranslationCacheKey) {
    await flushScope('translations');
    return tauriInvoke<Record<string, TranslationRecord>>('db_get_translation_records', { ...key });
  },
  async putTranslationDrafts(key: TranslationCacheKey, glossaryFingerprint: string, entries: TranslationDraft[]) {
    let revisions!: Record<string, string>;
    await orderedWrite('translations', async () => {
      revisions = await tauriInvoke<Record<string, string>>('db_put_translation_drafts', { ...key, glossaryFingerprint, entries });
    });
    return revisions;
  },
  async polishTranslations(key: TranslationCacheKey, glossaryFingerprint: string, entries: (TranslationDraft & { baseHash: string })[]) {
    let applied = false;
    await orderedWrite('translations', async () => {
      applied = await tauriInvoke<boolean>('db_polish_translations', { ...key, glossaryFingerprint, entries });
    });
    return applied;
  },
  schedulerSetPriority: (requestId: string, priority: number) => tauriInvoke<void>('llm_scheduler_set_priority', { requestId, priority }),
  async schedulerExecute(request: SchedulerRequest, signal?: AbortSignal, onDelta?: (delta: string) => void, draftKey?: string, requestId = createRequestId()) {
    const { Channel } = await import('@tauri-apps/api/core');
    let finished = false;
    const channel = onDelta ? new Channel<string>(delta => { if (!finished && !signal?.aborted) onDelta(delta); }) : undefined;
    signal?.throwIfAborted();
    const cancel = () => { void desktopAdapter.cancelRequest(requestId).catch(() => {}); };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const result = await tauriInvoke<string>('llm_scheduler_execute', { request, requestId, channel, draftKey });
      signal?.throwIfAborted();
      return result;
    } finally { finished = true; signal?.removeEventListener('abort', cancel); }
  },
  schedulerStatus: () => tauriInvoke<SchedulerStatus>('llm_scheduler_status'),
  schedulerPause: () => tauriInvoke<void>('llm_scheduler_pause'),
  schedulerResume: () => tauriInvoke<void>('llm_scheduler_resume'),
  schedulerConfig: () => tauriInvoke<SchedulerConfig>('llm_scheduler_get_config'),
  validateSchedulerConfig: (config: SchedulerConfig) => tauriInvoke<void>('llm_scheduler_validate_config', {config}),
  setSchedulerConfig: (config: SchedulerConfig) => tauriInvoke<void>('llm_scheduler_set_config', { config }),
  async schedulerCancelPaper(paperHash: string) {
    if (isTauriRuntime()) await tauriInvoke<void>('llm_scheduler_cancel_paper', { paperHash });
  },
  async watchScheduler(handler: (status: SchedulerStatus) => void) {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<SchedulerStatus>('llm-scheduler-status', event => handler(event.payload));
  },
  usageSummary: () => tauriInvoke<UsageSummary>('llm_usage_summary'),
  clearUsage: () => tauriInvoke<void>('llm_usage_clear'),
  ragIndexPaper: (paperHash?: string, sources?: RagSource[]) => tauriInvoke<IndexStats>('rag_index_paper', { paperHash, sources }),
  ragStatus: () => tauriInvoke<IndexStats>('rag_status'),
  ragClear: (paperHash?: string) => tauriInvoke<void>('rag_clear', { paperHash }),
  ragSearch: (query: string, paperHashes?: string[], limit = 6) => tauriInvoke<Citation[]>('rag_search', { query, paperHashes, limit }),
  ragAsk: (query: string, requestId: string, synthesis?: ModelProfile, paperHashes?: string[], limit = 6) =>
    tauriInvoke<LibraryAnswer>('rag_ask', { query, requestId, synthesis, paperHashes, limit }),
  updaterCheck: () => tauriInvoke<UpdateReport>('updater_check'),
  updaterInstall: () => tauriInvoke<void>('updater_install'),
  exportDiagnostics: (saveAs = false) => tauriInvoke<{ path: string; summary: Record<string, unknown> } | null>('diagnostics_export_bundle', { saveAs }),

  async getLaunchFiles(): Promise<string[]> {
    if (!isTauriRuntime()) return [];
    return tauriInvoke<string[]>('get_launch_files');
  },

  async subscribeOpenFiles(handler: (paths: string[]) => void): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen<string[]>('refpin://open-files', (event) => {
      if (Array.isArray(event.payload) && event.payload.length > 0) {
        handler(event.payload);
      }
    });
    return unlisten;
  },

  async pickPdfFiles(): Promise<string[] | null> {
    if (!isTauriRuntime()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const result = await open({
      multiple: true,
      filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
    });
    if (!result) return [];
    return Array.isArray(result) ? result : [result];
  },

  async pickDirectory(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const { open } = await import('@tauri-apps/plugin-dialog');
    const result = await open({
      directory: true,
      multiple: false,
    });
    return typeof result === 'string' && result.trim() ? result : null;
  },

  async subscribeWindowDragDrop(
    handler: (event: WindowDragDropEvent) => void,
  ): Promise<() => void> {
    if (!isTauriRuntime()) return () => {};
    try {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      const unlisten = await getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload;
        if (!payload) return;
        const dpr = typeof window !== 'undefined' && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
        const position =
          'position' in payload && payload.position
            ? {
                x: payload.position.x / dpr,
                y: payload.position.y / dpr,
              }
            : undefined;
        if (payload.type === 'enter') {
          handler({ type: 'enter', position, paths: payload.paths });
        } else if (payload.type === 'over') {
          handler({ type: 'over', position });
        } else if (payload.type === 'drop') {
          handler({ type: 'drop', position, paths: payload.paths });
        } else {
          handler({ type: 'leave' });
        }
      });
      return unlisten;
    } catch {
      return () => {};
    }
  },

  async readPdfFile(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
    if (!isTauriRuntime()) {
      throw new Error('Filesystem reads require Tauri desktop runtime.');
    }
    signal?.throwIfAborted();
    const buffer = await tauriInvoke<ArrayBuffer>('read_pdf_file', { path });
    signal?.throwIfAborted();
    return buffer;
  },

  async readPdfForReader(path: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const requestId = createRequestId();
    const cancel = () => { void this.cancelRequest(requestId).catch(() => {}); };
    signal.addEventListener('abort', cancel, {once:true});
    try {
      const frame = await tauriInvoke<ArrayBuffer>('read_pdf_file', {path, withDigest:true, requestId});
      signal.throwIfAborted();
      if (frame.byteLength < 37) throw new Error('Incomplete PDF response');
      const digest = Array.from(new Uint8Array(frame,0,32), byte => byte.toString(16).padStart(2,'0')).join('');
      return {bytes: new Uint8Array(frame,32), paperHash: 'v2-' + digest};
    } finally {signal.removeEventListener('abort',cancel);}
  },

  async fetchRemotePdf(url: string): Promise<ArrayBuffer> {
    if (isTauriRuntime()) {
      return tauriInvoke<ArrayBuffer>('fetch_remote_pdf', { url });
    }
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.arrayBuffer();
  },

  async fetchRemotePdfCached(url: string): Promise<RemotePdfPayload> {
    if (isTauriRuntime()) {
      const raw = await tauriInvoke<unknown>('fetch_remote_pdf_cached', { url });
      return unpackCachedRemotePdf(raw);
    }
    const buffer = await this.fetchRemotePdf(url);
    return { buffer, cachedPath: null };
  },

  async saveExportFile(defaultName: string, data: Uint8Array, ext: string): Promise<boolean> {
    if (isTauriRuntime()) {
      const path = await tauriInvoke<string | null>('select_export_path', { defaultName, ext });
      if (!path) return false;
      const payload =
        data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data : data.slice();
      await tauriInvoke<void>('write_export_file', payload, {
        headers: {
          'x-export-path': encodeURIComponent(path),
          'x-export-path-encoding': 'uri',
        },
      });
      return true;
    }
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const blob = new Blob([copy.buffer], {
      type: mimeTypeForExportExt(ext),
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultName;
    document.body.append(a);
    try {
      a.click();
    } finally {
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return true;
  },

  async postJson(
    url: string,
    headers: Record<string, string>,
    body: unknown,
    optsOrTimeout: number | HttpRequestOptions = 30_000,
  ): Promise<HttpJsonReply> {
    const opts = normalizeHttpOptions(optsOrTimeout, 30_000);
    if (opts.signal?.aborted) {
      throw createAbortError();
    }
    const serialized = JSON.stringify(body);
    if (isTauriRuntime()) {
      const requestId = opts.requestId ?? (opts.signal ? createRequestId() : undefined);
      const onAbort = () => {
        if (requestId) {
          void this.cancelRequest(requestId).catch(() => {});
        }
      };
      if (opts.signal) {
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        return await tauriInvoke<HttpJsonReply>('http_post_json', {
          url,
          headers,
          body: serialized,
          timeoutMs: opts.timeoutMs,
          ...(requestId ? { requestId } : {}),
          ...(opts.authSlot ? { authSlot: opts.authSlot } : {}),
        });
      } finally {
        if (opts.signal) {
          opts.signal.removeEventListener('abort', onAbort);
        }
      }
    }
    const { controller, cleanup } = createLinkedController(opts);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: serialized,
        signal: controller.signal,
      });
      return { status: res.status, ok: res.ok, body: await res.text() };
    } finally {
      cleanup();
    }
  },

  async postSse(
    url: string,
    headers: Record<string, string>,
    body: unknown,
    onChunk: (delta: string) => void,
    opts?: HttpRequestOptions,
  ): Promise<void> {
    const resolved = normalizeHttpOptions(opts, 60_000);
    if (resolved.signal?.aborted) {
      throw createAbortError();
    }
    const serialized = JSON.stringify(body);

    if (isTauriRuntime()) {
      const requestId = resolved.requestId ?? createRequestId();
      const { listen } = await import('@tauri-apps/api/event');
      let streamError: string | null = null;
      let aborted = false;

      const unlisten = await listen<SseChunkPayload>(SSE_CHUNK_EVENT, (event) => {
        const payload = event.payload;
        if (!payload || payload.requestId !== requestId) return;
        if (payload.chunk) {
          onChunk(payload.chunk);
        }
        if (payload.error) {
          streamError = payload.error;
        }
      });

      const onAbort = () => {
        aborted = true;
        void this.cancelRequest(requestId).catch(() => {});
      };

      if (resolved.signal) {
        if (resolved.signal.aborted) {
          unlisten();
          throw createAbortError();
        }
        resolved.signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        await tauriInvoke<void>('http_post_sse', {
          url,
          headers,
          body: serialized,
          timeoutMs: resolved.timeoutMs,
          requestId,
          ...(resolved.authSlot ? { authSlot: resolved.authSlot } : {}),
        });
        if (aborted) {
          throw createAbortError();
        }
        if (streamError) {
          throw new Error(streamError);
        }
      } catch (err) {
        if (aborted) {
          throw createAbortError();
        }
        throw err;
      } finally {
        if (resolved.signal) {
          resolved.signal.removeEventListener('abort', onAbort);
        }
        unlisten();
      }
      return;
    }

    const { controller, cleanup } = createLinkedController(resolved);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...headers,
        },
        body: serialized,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const reader = res.body?.getReader();
      if (!reader) {
        const text = await res.text();
        if (text) {
          const parsed = parseWebSseLine(text);
          onChunk(parsed.delta ?? text);
        }
        return;
      }
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        let finished = false;
        for (const rawLine of lines) {
          const action = parseWebSseLine(rawLine);
          if (action.delta) onChunk(action.delta);
          if (action.done) {
            finished = true;
            break;
          }
        }
        if (finished) {
          buffer = '';
          break;
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const action = parseWebSseLine(buffer);
        if (action.delta) onChunk(action.delta);
      }
    } finally {
      cleanup();
    }
  },

  async cancelRequest(requestId: string): Promise<void> {
    const ctrl = inFlightControllers.get(requestId);
    if (ctrl) {
      ctrl.abort();
      inFlightControllers.delete(requestId);
    }
    if (isTauriRuntime()) {
      await tauriInvoke<boolean | void>('cancel_http_request', { requestId });
    }
  },

  async getJson<T = unknown>(
    url: string,
    optsOrTimeout: number | HttpRequestOptions = 5_000,
  ): Promise<HttpGetJsonReply<T>> {
    const opts = normalizeHttpOptions(optsOrTimeout, 5_000);
    if (isTauriRuntime()) {
      const reply = await tauriInvoke<HttpJsonReply>('http_get_json', {
        url,
        timeoutMs: opts.timeoutMs,
        ...(opts.headers ? { headers: opts.headers } : {}),
        ...(opts.authSlot ? { authSlot: opts.authSlot } : {}),
      });
      return {
        status: reply.status,
        ok: reply.ok,
        data: parseJsonSafe<T>(reply.body),
        body: reply.body,
      };
    }
    const { controller, cleanup } = createLinkedController(opts);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json', ...(opts.headers ?? {}) },
        signal: controller.signal,
      });
      const body = await res.text();
      return { status: res.status, ok: res.ok, data: parseJsonSafe<T>(body), body };
    } finally {
      cleanup();
    }
  },

  async listRecentPapers(limit = 40): Promise<RecentPaperRecord[]> {
    if (isTauriRuntime()) {
      return tauriInvoke<RecentPaperRecord[]>('db_list_recent_papers', { limit });
    }
    const rows = readLocal<RecentPaperRecord[]>('recent', []);
    return rows.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, limit);
  },

  async upsertPaper(record: RecentPaperRecord): Promise<void> {
    if (isTauriRuntime()) {
      await orderedWrite('paper.' + record.paperHash, () => tauriInvoke<void>('db_upsert_paper', { record }));
      return;
    }
    const rows = readLocal<RecentPaperRecord[]>('recent', []).filter(
      (r) => r.paperHash !== record.paperHash,
    );
    rows.unshift(record);
    writeLocal('recent', rows.slice(0, 50));
  },

  async deletePaper(paperHash: string): Promise<void> {
    if (isTauriRuntime()) {
      await flushOrderedWrites();
      await tauriInvoke<void>('db_delete_paper', { paperHash });
      return;
    }
    const rows = readLocal<RecentPaperRecord[]>('recent', []).filter(
      (r) => r.paperHash !== paperHash,
    );
    writeLocal('recent', rows);
    await this.clearTranslations(paperHash);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(`${FALLBACK_PREFIX}pins.${paperHash}`);
        window.localStorage.removeItem(`${FALLBACK_PREFIX}highlights.${paperHash}`);
        window.localStorage.removeItem(`${FALLBACK_PREFIX}kv.canvas.state.${paperHash}`);
      } catch {
        // Ignore storage errors
      }
    }
  },

  async loadPaperState(paperHash: string): Promise<LoadedPaperState> {
    if (isTauriRuntime()) {
      await Promise.all([flushScope("pins." + paperHash), flushScope("highlights." + paperHash)]);
      const payload = await tauriInvoke<{
        record: RecentPaperRecord | null;
        pinsJson: string[];
        highlightsJson: string[];
      }>('db_load_paper_state', { paperHash });
      return {
        record: payload.record,
        pins: payload.pinsJson
          .map((raw) => {
            try {
              return JSON.parse(raw) as PersistedPinnedItem;
            } catch {
              return null;
            }
          })
          .filter((x): x is PersistedPinnedItem => x !== null),
        highlights: payload.highlightsJson
          .map((raw) => {
            try {
              return JSON.parse(raw) as Highlight;
            } catch {
              return null;
            }
          })
          .filter((x): x is Highlight => x !== null),
      };
    }
    const record =
      readLocal<RecentPaperRecord[]>('recent', []).find((r) => r.paperHash === paperHash) ?? null;
    const pins = readLocal<PersistedPinnedItem[]>(`pins.${paperHash}`, []);
    const highlights = readLocal<Highlight[]>(`highlights.${paperHash}`, []);
    return { record, pins, highlights };
  },

  async migratePaperIdentity(legacyHash: string, paperHash: string, filePath: string | null) {
    await flushOrderedWrites();
    await tauriInvoke('db_migrate_paper_identity', { legacyHash, paperHash, filePath });
  },

  async savePins(paperHash: string, items: PinnedItem[], previous?: PinnedItem[]): Promise<void> {
    const stripped = items.map(stripPinForStorage);
    if (isTauriRuntime()) {
      await orderedWrite('pins.' + paperHash, () => tauriInvoke<void>('db_save_pins', {
        paperHash, items: notePairs(stripped), previous: previous && notePairs(previous.map(stripPinForStorage)),
      }));
      return;
    }
    writeLocal(`pins.${paperHash}`, stripped);
  },

  async saveHighlights(paperHash: string, items: Highlight[], previous?: Highlight[]): Promise<void> {
    if (isTauriRuntime()) {
      await orderedWrite('highlights.' + paperHash, () => tauriInvoke<void>('db_save_highlights', {
        paperHash, items: notePairs(items), previous: previous && notePairs(previous),
      }));
      return;
    }
    writeLocal(`highlights.${paperHash}`, items);
  },

  async importCrossCanvas(legacy: PersistedCanvasState): Promise<PersistedCanvasState> {
    return tauriInvoke<PersistedCanvasState>("load_canvas", {paperHash: "", legacy});
  },

  async loadCanvasState(paperHash: string): Promise<PersistedCanvasState | null> {
    if (isTauriRuntime()) {
      await flushScope('canvas.' + paperHash);
      return tauriInvoke<PersistedCanvasState>('load_canvas', { paperHash });
    }
    const raw = await this.getKv<Partial<PersistedCanvasState>>(`canvas.state.${paperHash}`);
    if (!raw || typeof raw !== 'object') return null;
    const edges = Array.isArray(raw.edges)
      ? raw.edges.filter(
          (e): e is CanvasEdge =>
            Boolean(
              e &&
                typeof e.id === 'string' &&
                typeof e.fromId === 'string' &&
                typeof e.toId === 'string',
            ),
        )
      : [];
    const groups = Array.isArray(raw.groups)
      ? raw.groups.filter(
          (g): g is CanvasGroup =>
            Boolean(
              g &&
                typeof g.id === 'string' &&
                typeof g.title === 'string' &&
                typeof g.x === 'number' &&
                Number.isFinite(g.x) &&
                typeof g.y === 'number' &&
                Number.isFinite(g.y) &&
                typeof g.width === 'number' &&
                Number.isFinite(g.width) &&
                typeof g.height === 'number' &&
                Number.isFinite(g.height),
            ),
        )
      : [];
    const vp = raw.viewport;
    const viewport =
      vp &&
      typeof vp.x === 'number' &&
      Number.isFinite(vp.x) &&
      typeof vp.y === 'number' &&
      Number.isFinite(vp.y) &&
      typeof vp.scale === 'number' &&
      Number.isFinite(vp.scale)
        ? { x: vp.x, y: vp.y, scale: vp.scale }
        : undefined;
    return {
      edges,
      groups,
      ...(viewport ? { viewport } : {}),
    };
  },

  async saveCanvasState(
    paperHash: string,
    state: PersistedCanvasState,
    previous?: PersistedCanvasState,
  ): Promise<void> {
    if (isTauriRuntime()) {
      // Avoid transmitting unchanged comparison cards (which may contain image data)
      // when a user pans, renames a group, or edits an edge.
      const next = { ...state };
      const before = previous && { ...previous };
      const collections = ['cards', 'edges', 'groups'] as const;
      if (before) {
        for (const key of collections) {
          if (next[key] === before[key]) {
            delete next[key];
            delete before[key];
          }
        }
      }
      if (before && collections.every(key => !next[key]?.length) && collections.some(key => before[key]?.length)) {
        const removed = Object.fromEntries(collections.filter(key => before[key]?.length)
          .map(key => [key, before[key]!.map(item => item.id)]));
        return orderedWrite('canvas.' + paperHash, () =>
          tauriInvoke<void>('delete_canvas_entities', { paperHash, removed, viewport: state.viewport }));
      }
      return orderedWrite('canvas.' + paperHash, () =>
        tauriInvoke<void>('save_canvas', { paperHash, state: next, previous: before }));
    }
    await this.setKv(`canvas.state.${paperHash}`, state);
  },

  async getTranslations(
    paperHash: string,
    providerKey: string,
    model: string,
    targetLang: string,
  ): Promise<Record<string, string>> {
    if (isTauriRuntime()) {
      await flushScope('translations');
      return tauriInvoke<Record<string, string>>('db_get_translations', {
        paperHash,
        providerKey,
        model,
        targetLang,
      });
    }
    return readLocal<Record<string, string>>(
      `tr.${paperHash}.${providerKey}.${model}.${targetLang}`,
      {},
    );
  },

  async putTranslations(
    paperHash: string,
    providerKey: string,
    model: string,
    targetLang: string,
    entries: Array<{ blockHash: string; translatedText: string }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    if (isTauriRuntime()) {
      await orderedWrite('translations', () => tauriInvoke<void>('db_put_translations', {
        paperHash,
        providerKey,
        model,
        targetLang,
        entries,
      }));
      return;
    }
    const key = `tr.${paperHash}.${providerKey}.${model}.${targetLang}`;
    const prev = readLocal<Record<string, string>>(key, {});
    for (const e of entries) prev[e.blockHash] = e.translatedText;
    writeLocal(key, prev);

    const index = readLocal<Record<string, TrIndexMeta>>(TR_INDEX_KEY, {});
    index[key] = { paperHash, providerKey, model, targetLang };
    writeLocal(TR_INDEX_KEY, index);
  },

  async getKv<T>(key: string): Promise<T | null> {
    if (isTauriRuntime()) {
      const raw = await tauriInvoke<string | null>('db_get_kv', { key });
      if (!raw) return null;
      return parseJsonSafe<T>(raw);
    }
    return readLocal<T | null>(`kv.${key}`, null);
  },

  async setKv(key: string, value: unknown): Promise<void> {
    if (isTauriRuntime()) {
      const valueJson = JSON.stringify(value);
      await orderedWrite('kv.' + key, () => tauriInvoke<void>('db_set_kv', { key, valueJson }));
      return;
    }
    writeLocal(`kv.${key}`, value);
  },

  async clearTranslations(paperHash?: string): Promise<void> {
    if (isTauriRuntime()) {
      await orderedWrite('translations', () => tauriInvoke<void>('db_clear_translations', { paperHash: paperHash ?? null }));
      return;
    }
    if (typeof window === 'undefined') return;
    try {
      const prefix = `${FALLBACK_PREFIX}tr.${paperHash ? `${paperHash}.` : ''}`;
      const toRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith(prefix)) toRemove.push(key);
      }
      for (const key of toRemove) window.localStorage.removeItem(key);

      const index = readLocal<Record<string, TrIndexMeta>>(TR_INDEX_KEY, {});
      let changed = false;
      for (const [k, meta] of Object.entries(index)) {
        if (!paperHash || meta.paperHash === paperHash) {
          delete index[k];
          changed = true;
        }
      }
      if (changed) writeLocal(TR_INDEX_KEY, index);
    } catch {
      // Ignore storage errors in browser fallback mode
    }
  },

  async getExplanation(cacheKey: string): Promise<string | null> {
    if (isTauriRuntime()) {
      await flushScope('explanation.' + cacheKey);
      return tauriInvoke<string | null>('db_get_explanation', { cacheKey });
    }
    return readLocal<string | null>(`exp.${cacheKey}`, null);
  },

  async putExplanation(cacheKey: string, paperHash: string, markdown: string): Promise<void> {
    if (isTauriRuntime()) {
      await orderedWrite('explanation.' + cacheKey, () => tauriInvoke<void>('db_put_explanation', { cacheKey, paperHash, markdown }));
      return;
    }
    writeLocal(`exp.${cacheKey}`, markdown);
  },

  async exportArchive(includeApiKey = false): Promise<string> {
    if (isTauriRuntime()) {
      await flushOrderedWrites();
      return tauriInvoke<string>('db_export_archive', { includeApiKey });
    }
    const recent = readLocal<RecentPaperRecord[]>('recent', []);
    const papers = recent.map((record) => ({
      record,
      pins: readLocal<PersistedPinnedItem[]>(`pins.${record.paperHash}`, []),
      highlights: readLocal<Highlight[]>(`highlights.${record.paperHash}`, []),
    }));

    const translations: ArchiveBackupTranslation[] = [];
    const index = readLocal<Record<string, TrIndexMeta>>(TR_INDEX_KEY, {});
    for (const [storageKey, meta] of Object.entries(index)) {
      const map = readLocal<Record<string, string>>(storageKey, {});
      for (const [blockHash, translatedText] of Object.entries(map)) {
        translations.push({
          paperHash: meta.paperHash,
          providerKey: meta.providerKey,
          model: meta.model,
          targetLang: meta.targetLang,
          blockHash,
          translatedText,
        });
      }
    }

    const rawPrefs = readLocal<ArchiveBackupPayload['preferences'] | null>('kv.preferences.v1', null);
    const profile = rawPrefs?.translateProfile;
    const preferences = rawPrefs ? {
      theme: rawPrefs.theme, autoSyncEnabled: rawPrefs.autoSyncEnabled,
      windowChromeStyle: rawPrefs.windowChromeStyle,
      keepFigureColor: rawPrefs.keepFigureColor, readingRulerEnabled: rawPrefs.readingRulerEnabled,
      scholarLookupEnabled: rawPrefs.scholarLookupEnabled,
      translateProfile: profile && {
        targetLang: profile.targetLang, model: profile.model, concurrency: profile.concurrency,
        providerKind: profile.providerKind, useGlossaryPrompt: profile.useGlossaryPrompt,
        glossaryAutoUpdate: profile.glossaryAutoUpdate,
        polishMode: profile.polishMode, streamingTranslationEnabled: profile.streamingTranslationEnabled,
        stressFactor: profile.stressFactor, rubyTermMode: profile.rubyTermMode,
      },
    } : undefined;
    const payload: ArchiveBackupPayload = {
      version: 1,
      exportedAt: Date.now(),
      app: 'refpin-desktop',
      papers,
      ...(translations.length > 0 ? { translations } : {}),
      preferences,
    };
    return JSON.stringify(payload, null, 2);
  },

  async importArchive(
    json: string,
  ): Promise<{ papersImported: number; translationsImported: number }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ papersImported: number; translationsImported: number }>(
        'db_import_archive',
        { json },
      );
    }
    const parsed = JSON.parse(json) as Partial<ArchiveBackupPayload>;
    if (parsed.version !== 1 || !Array.isArray(parsed.papers)) {
      throw new Error('Invalid archive backup format.');
    }
    const existing = readLocal<RecentPaperRecord[]>('recent', []);
    const byHash = new Map<string, RecentPaperRecord>(existing.map((r) => [r.paperHash, r]));
    let papersImported = 0;
    for (const entry of parsed.papers) {
      if (!entry?.record?.paperHash) continue;
      const prev = byHash.get(entry.record.paperHash);
      if (!prev || entry.record.lastOpenedAt >= prev.lastOpenedAt) {
        byHash.set(entry.record.paperHash, entry.record);
        if (Array.isArray(entry.pins)) writeLocal(`pins.${entry.record.paperHash}`, entry.pins);
        if (Array.isArray(entry.highlights)) {
          writeLocal(`highlights.${entry.record.paperHash}`, entry.highlights);
        }
        papersImported += 1;
      }
    }
    const merged = [...byHash.values()]
      .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)
      .slice(0, 50);
    writeLocal('recent', merged);

    let translationsImported = 0;
    if (Array.isArray(parsed.translations)) {
      for (const tr of parsed.translations) {
        if (!tr?.paperHash || !tr?.blockHash) continue;
        await this.putTranslations(tr.paperHash, tr.providerKey, tr.model, tr.targetLang, [
          { blockHash: tr.blockHash, translatedText: tr.translatedText },
        ]);
        translationsImported += 1;
      }
    }

    if (parsed.preferences && typeof parsed.preferences === 'object') {
      const existingPrefs = readLocal<ArchiveBackupPayload['preferences'] | null>(
        'kv.preferences.v1',
        null,
      );
      const localKey = existingPrefs?.translateProfile?.apiKey?.trim() ?? '';
      const incomingKey = parsed.preferences.translateProfile?.apiKey?.trim() ?? '';
      const nextPrefs = {
        ...parsed.preferences,
        ...(parsed.preferences.translateProfile
          ? {
              translateProfile: {
                ...parsed.preferences.translateProfile,
                apiKey: incomingKey || localKey,
              },
            }
          : {}),
      };
      writeLocal('kv.preferences.v1', nextPrefs);
    }

    return { papersImported, translationsImported };
  },

  async listPaperTerms(paperHash: string): Promise<PaperTermRecord[]> {
    if (isTauriRuntime()) {
      await flushScope('terms.' + paperHash);
      return tauriInvoke<PaperTermRecord[]>('list_paper_terms', { paperHash });
    }
    return readLocal<PaperTermRecord[]>(`terms.${paperHash}`, []);
  },

  async upsertPaperTerm(record: PaperTermRecord): Promise<void> {
    if (isTauriRuntime()) {
      await orderedWrite('terms.' + record.paperHash, () => tauriInvoke<void>('upsert_paper_term', { record }));
      return;
    }
    const prev = readLocal<PaperTermRecord[]>(`terms.${record.paperHash}`, []).filter(
      (r) => r.term !== record.term,
    );
    prev.push({ ...record, updatedAt: record.updatedAt > 0 ? record.updatedAt : Date.now() });
    writeLocal(`terms.${record.paperHash}`, prev);
  },

  async deletePaperTerm(paperHash: string, term: string): Promise<void> {
    if (isTauriRuntime()) {
      await orderedWrite('terms.' + paperHash, () => tauriInvoke<void>('delete_paper_term', { paperHash, term }));
      return;
    }
    const prev = readLocal<PaperTermRecord[]>(`terms.${paperHash}`, []).filter(
      (r) => r.term !== term,
    );
    writeLocal(`terms.${paperHash}`, prev);
  },

  async reindexPaper(paperHash: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke<void>('backend_reindex_paper', { paperHash });
  },

  async indexPaperPages(paperId: string, pages: IndexedPage[]): Promise<number> {
    return isTauriRuntime() ? tauriInvoke<number>('index_paper_pages', { paperId, pages }) : 0;
  },

  async searchPaperPages(query: string, limit = 50): Promise<PageSearchHit[]> {
    return isTauriRuntime() ? tauriInvoke<PageSearchHit[]>('search_paper_pages', { query, limit }) : [];
  },

  async searchLibrary(query: string, limit = 50): Promise<FullTextSearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    if (isTauriRuntime()) {
      return tauriInvoke<FullTextSearchHit[]>('backend_search_library', {
        query: trimmed,
        limit,
      });
    }
    const needle = trimmed.toLowerCase();
    const recent = readLocal<RecentPaperRecord[]>('recent', []);
    return recent
      .filter((r) => r.fileName.toLowerCase().includes(needle))
      .slice(0, limit)
      .map((r) => ({
        paperHash: r.paperHash,
        fileName: r.fileName,
        sourceKind: 'paper',
        pageNumber: null,
        snippet: '',
      }));
  },

  async getCredentialStatus(): Promise<CredentialStatus> {
    if (!isTauriRuntime()) {
      return {
        llmApiKey: false,
        externalParserToken: false,
        webdavPassword: false,
        syncE2ePassphrase: false,
        semanticScholarApiKey: false,
      };
    }
    return tauriInvoke<CredentialStatus>('backend_get_credential_status');
  },

  async setCredential(slot: CredentialSlot, secret: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke<void>('backend_set_credential', { slot, secret });
  },

  async deleteCredential(slot: CredentialSlot): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke<void>('backend_delete_credential', { slot });
  },

  async probeSync(config: CloudSyncConfig): Promise<void> {
    if (!isTauriRuntime()) {
      throw new Error('Cloud sync requires the Tauri desktop runtime.');
    }
    await tauriInvoke<void>('backend_probe_sync', {
      config: {
        mode: config.mode,
        ...(config.s3 ? { s3: config.s3 } : {}),
        folderPath: config.folderPath,
        webdavUrl: config.webdavUrl,
        webdavUsername: config.webdavUsername,
        encryptE2e: config.encryptE2e,
        syncNotes: config.syncNotes,
        syncTranslations: config.syncTranslations,
        syncPdfCache: config.syncPdfCache,
      },
    });
  },

  async syncNow(config: CloudSyncConfig): Promise<SyncReport> {
    if (!isTauriRuntime()) {
      throw new Error('Cloud sync requires the Tauri desktop runtime.');
    }
    await flushOrderedWrites();
    return tauriInvoke<SyncReport>('backend_sync_now', {
      config: {
        mode: config.mode,
        ...(config.s3 ? { s3: config.s3 } : {}),
        folderPath: config.folderPath,
        webdavUrl: config.webdavUrl,
        webdavUsername: config.webdavUsername,
        encryptE2e: config.encryptE2e,
        syncNotes: config.syncNotes,
        syncTranslations: config.syncTranslations,
        syncPdfCache: config.syncPdfCache,
      },
    });
  },

  async getPdfCacheStats(maxBytes?: number): Promise<PdfCacheStats> {
    if (!isTauriRuntime()) {
      return { fileCount: 0, totalBytes: 0, maxBytes: maxBytes ?? 512 * 1024 * 1024 };
    }
    return tauriInvoke<PdfCacheStats>('backend_pdf_cache_stats', {
      ...(typeof maxBytes === 'number' ? { maxBytes } : {}),
    });
  },

  async clearPdfCache(): Promise<number> {
    if (!isTauriRuntime()) return 0;
    return tauriInvoke<number>('backend_clear_pdf_cache');
  },

  async enforcePdfCacheLimit(maxBytes?: number): Promise<number> {
    if (!isTauriRuntime()) return 0;
    return tauriInvoke<number>('backend_enforce_pdf_cache_limit', {
      ...(typeof maxBytes === 'number' ? { maxBytes } : {}),
    });
  },

  getLayoutModelStatus: () => tauriInvoke<LayoutModelStatus>('layout_model_status'),
  downloadLayoutModel: (customUrl?: string) => tauriInvoke<void>('layout_model_download', { customUrl }),
  cancelLayoutModel: () => tauriInvoke<void>('layout_model_cancel'),
  deleteLayoutModel: () => tauriInvoke<void>('layout_model_delete'),
  async onLayoutModelProgress(handler: (progress: LayoutModelProgress) => void) {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<LayoutModelProgress>('layout-model-download-progress', event => handler(event.payload));
  },
  layoutCacheGet: (key: LayoutCacheKey) => tauriInvoke<ParsedPageLayout | null>('layout_cache_get', { key }),
  layoutCachePut: (key: LayoutCacheKey, page: ParsedPageLayout) => tauriInvoke<void>('layout_cache_put', { key, page }),
  layoutCacheClear: (paperHash?: string) => tauriInvoke<void>('layout_cache_clear', { paperHash }),
  async cancelLayoutParse(paperHash: string) {
    if (isTauriRuntime()) await tauriInvoke<void>('layout_parse_cancel', { paperHash });
  },
  async getLayoutParserStatus(): Promise<LayoutParserStatus> {
    if (!isTauriRuntime()) {
      return { onnxCompiled: false, onnxModelReady: false, modelPath: '' };
    }
    return tauriInvoke<LayoutParserStatus>('backend_layout_parser_status');
  },

  async parsePageLayout(
    meta: ParsePageLayoutMeta,
    pagePngBytes: Uint8Array,
    queue?: Pick<LayoutCacheKey, 'parserKey' | 'renderFingerprint'> & { priority: LayoutPriority },
  ): Promise<ParsedPageLayout> {
    if (!isTauriRuntime()) {
      throw new Error('Backend layout parser requires the Tauri desktop runtime.');
    }
    const payload =
      pagePngBytes.byteOffset === 0 && pagePngBytes.byteLength === pagePngBytes.buffer.byteLength
        ? pagePngBytes
        : pagePngBytes.slice();
    const safeMeta = {
      config: {
        engine: meta.config.engine,
        onnxModelReady: meta.config.onnxModelReady,
        externalPreset: meta.config.externalPreset,
        externalEndpoint: meta.config.externalEndpoint,
        autoSuggestComplexPages: meta.config.autoSuggestComplexPages,
      },
      paperHash: meta.paperHash,
      pageNumber: meta.pageNumber,
      pageWidthPt: meta.pageWidthPt,
      pageHeightPt: meta.pageHeightPt,
      ...queue,
    };
    return tauriInvoke<ParsedPageLayout>(queue ? 'layout_parse_enqueue' : 'backend_parse_page_layout', payload, {
      headers: {
        'x-layout-request': encodeURIComponent(JSON.stringify(safeMeta)),
      },
    });
  },

  hydrateReferences(requestId: string, references: ReferenceQuery[]) {
    return tauriInvoke<ScholarPaperHit[]>('backend_scholar_hydrate_references', {
      requestId,
      references,
    });
  },
  cancelHydration(requestId: string) {
    return tauriInvoke<void>('backend_scholar_cancel_hydration', { requestId });
  },
  cachedReference(reference: ReferenceQuery) {
    return tauriInvoke<ScholarPaperHit | null>('backend_scholar_get_cached_reference', {
      reference,
    });
  },
  citationGraph(reference: ReferenceQuery, direction: 'references' | 'citations') {
    return tauriInvoke<ScholarPaperHit[]>('backend_scholar_' + direction, { reference });
  },
  getLibraryConfig() {
    return tauriInvoke<LibraryConfig>('library_bridge_get_config');
  },
  setLibraryConfig(config: LibraryConfig) {
    return tauriInvoke<void>('library_bridge_set_config', { config });
  },
  detectZotero() {
    return tauriInvoke<string | null>('library_bridge_detect_zotero');
  },
  scanLibrary(watchedOnly = false) {
    return tauriInvoke<LibraryPdf[]>('library_bridge_scan', { watchedOnly });
  },
  listSnapshots() {
    return tauriInvoke<string[]>('sync_list_local_snapshots');
  },
  async restoreSnapshot(name: string) {
    await flushOrderedWrites();
    return tauriInvoke<void>('sync_restore_local_snapshot', { name });
  },
  getProxy() {
    return tauriInvoke<ProxyConfig>('http_get_proxy');
  },
  setProxy(config: ProxyConfig) {
    return tauriInvoke<void>('http_set_proxy', { config });
  },
  testProxy(config: ProxyConfig) {
    return tauriInvoke<{ reachable: boolean; latencyMs: number; error: string | null }>(
      'http_test_proxy',
      { config },
    );
  },
  cancelDownload(requestId: string) {
    return tauriInvoke<boolean>('http_cancel_download', { requestId });
  },
  async onDownloadProgress(fn: (event: DownloadProgress) => void) {
    const { listen } = await import('@tauri-apps/api/event');
    return listen<DownloadProgress>('remote-pdf-download-progress', (event) => fn(event.payload));
  },
  async downloadPdf(
    requestId: string,
    url: string,
    hints?: Pick<ReferenceQuery, 'arxivId' | 'doi'>,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    if (!isTauriRuntime() && signal) {
      const response = await fetch(url, {signal});
      if (!response.ok) throw new Error('PDF download failed');
      return {buffer: await response.arrayBuffer(), cachedPath: null};
    }
    if (!isTauriRuntime()) return this.fetchRemotePdfCached(url);
    return unpackCachedRemotePdf(
      await tauriInvoke('http_download_pdf_stream', { requestId, url, ...hints }),
    );
  },

  async searchScholar(request: ScholarSearchRequest): Promise<ScholarSearchResponse> {
    if (!isTauriRuntime()) {
      return searchScholarWebFallback(request);
    }
    return tauriInvoke<ScholarSearchResponse>('backend_scholar_search', {
      request: {
        query: request.query,
        mode: request.mode ?? 'auto',
        sort: request.sort ?? 'relevance',
        ...(typeof request.limit === 'number' ? { limit: request.limit } : {}),
        ...(request.contactEmail?.trim() ? { contactEmail: request.contactEmail.trim() } : {}),
      },
    });
  },

  async resolveScholarOa(doi: string, contactEmail?: string): Promise<ScholarOaResolution> {
    if (!isTauriRuntime()) {
      return resolveScholarOaWebFallback(doi, contactEmail);
    }
    return tauriInvoke<ScholarOaResolution>('backend_scholar_resolve_oa', {
      doi,
      ...(contactEmail?.trim() ? { contactEmail: contactEmail.trim() } : {}),
    });
  },

  async openExternalUrl(url: string): Promise<void> {
    const trimmed = url.trim();
    let safeHref: string;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Only http(s) URLs are allowed.');
      }
      safeHref = parsed.toString();
    } catch {
      throw new Error('Invalid external URL.');
    }
    if (!isTauriRuntime()) {
      window.open(safeHref, '_blank', 'noopener,noreferrer');
      return;
    }
    await tauriInvoke<void>('open_external_url', { url: safeHref });
  },

  async openAppDataDir(): Promise<string> {
    if (!isTauriRuntime()) {
      throw new Error('Opening local data directory requires the Tauri desktop runtime.');
    }
    return tauriInvoke<string>('open_app_data_dir');
  },

  async logDiagnosticEvent(
    level: 'info' | 'warn' | 'error',
    source: string,
    message: string,
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    await tauriInvoke<void>('append_diagnostic_log', { level, source, message }).catch(() => {});
  },
};
