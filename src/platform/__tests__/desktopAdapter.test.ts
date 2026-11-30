import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecentPaperRecord, SseChunkPayload } from '../../domain/desktop';

const mockInvoke = vi.fn();
const mockListen = vi.fn();
const mockSave = vi.fn();
const mockOpen = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
  Channel: class { constructor(readonly onmessage: (delta: string) => void) {} },
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  save: (...args: unknown[]) => mockSave(...args),
  open: (...args: unknown[]) => mockOpen(...args),
}));

import {
  SSE_CHUNK_EVENT,
  flushOrderedWrites, hasFailedWrites,
  desktopAdapter,
  isTauriRuntime,
  stripPinForStorage,
  unpackCachedRemotePdf,
} from '../desktopAdapter';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function packFramedCachedPdf(cachedPath: string, pdfBytes: Uint8Array): ArrayBuffer {
  const pathBytes = new TextEncoder().encode(cachedPath);
  const out = new Uint8Array(8 + pathBytes.byteLength + pdfBytes.byteLength);
  out.set([0x52, 0x50, 0x46, 0x43], 0); // "RPFC"
  new DataView(out.buffer).setUint32(4, pathBytes.byteLength, false);
  out.set(pathBytes, 8);
  out.set(pdfBytes, 8 + pathBytes.byteLength);
  return out.buffer;
}

const sampleRecord: RecentPaperRecord = {
  paperHash: 'hash-attention',
  filePath: 'C:/papers/attention.pdf',
  fileName: 'attention.pdf',
  sampleId: null,
  numPages: 15,
  lastPage: 4,
  lastScrollTop: 320,
  scale: 1.25,
  lastOpenedAt: 1700000000000,
  pinCount: 1,
};

let originalWindow: unknown;
let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  originalWindow = (globalThis as { window?: unknown }).window;
  originalFetch = globalThis.fetch;
  mockInvoke.mockReset();
  mockListen.mockReset();
  mockSave.mockReset();
  mockOpen.mockReset();

  const storage = createMemoryStorage();
  (globalThis as { window?: unknown }).window = {
    localStorage: storage,
    setTimeout: globalThis.setTimeout.bind(globalThis),
  };
});

afterEach(() => {
  (globalThis as { window?: unknown }).window = originalWindow;
  globalThis.fetch = originalFetch;
});

it('retains a rejected canvas delta until acknowledged and waits for the next delta before closing', async () => {
  window.__TAURI_INTERNALS__ = {};
  const first = {edges: [{id:'a'}]} as Parameters<typeof desktopAdapter.saveCanvasState>[1];
  const second = {edges: [...first.edges!, {id:'b'}]} as typeof first;
  mockInvoke.mockRejectedValueOnce(new Error('SQLite busy'));
  await expect(desktopAdapter.saveCanvasState('p',first,{edges:[],groups:[]})).rejects.toThrow('SQLite busy');
  expect(hasFailedWrites()).toBe(true);
  let release!: () => void;
  mockInvoke.mockResolvedValueOnce(undefined).mockImplementationOnce(() => new Promise<void>(resolve => {release=resolve;}));
  const edit = desktopAdapter.saveCanvasState('p', second, first);
  let flushed=false;
  const close=flushOrderedWrites().then(() => {flushed=true;});
  await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(3));
  expect(mockInvoke.mock.calls[1]).toEqual(mockInvoke.mock.calls[0]);
  expect(mockInvoke.mock.calls[2][1].previous).toEqual(first);
  expect(flushed).toBe(false);
  release();
  await Promise.all([edit,close]);
  expect(hasFailedWrites()).toBe(false);
});

describe('desktop intelligence commands', () => {
  it('routes scheduled chat, scoped retrieval, ledger, updates and exports through IPC', async () => {
    window.__TAURI_INTERNALS__ = {};
    const request = {taskKind:'deep_explain' as const, paperHash:'paper', endpoint:'http://localhost/v1/chat/completions', model:'test',provider:'ollama',messages:[{role:'user',content:'question'}]};
    mockInvoke.mockResolvedValueOnce('answer');
    expect(await desktopAdapter.schedulerExecute(request)).toBe('answer');
    expect(mockInvoke.mock.calls[0]).toEqual(['llm_scheduler_execute',expect.objectContaining({request,requestId:expect.any(String)}),undefined]);
    await desktopAdapter.ragAsk('question','request',undefined,['paper'],3);
    expect(mockInvoke).toHaveBeenCalledWith('rag_ask',{query:'question',requestId:'request',synthesis:undefined,paperHashes:['paper'],limit:3},undefined);
    await desktopAdapter.schedulerCancelPaper('paper');
    await desktopAdapter.usageSummary();
    await desktopAdapter.updaterCheck();
    await desktopAdapter.exportDiagnostics(true);
    expect(mockInvoke.mock.calls.slice(2).map(c=>c[0])).toEqual(['llm_scheduler_cancel_paper','llm_usage_summary','updater_check','diagnostics_export_bundle']);
    expect(mockInvoke.mock.calls.at(-1)?.[1]).toEqual({saveAs:true});
  });
});

describe('unpackCachedRemotePdf', () => {
  it('unpacks RPFC length-prefixed binary frames with UTF-8 paths', () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\nbody');
    const framed = packFramedCachedPdf('C:\\Users\\Zero\\pdf_cache\\论文_abc.pdf', pdf);
    const result = unpackCachedRemotePdf(framed);
    expect(result.cachedPath).toBe('C:\\Users\\Zero\\pdf_cache\\论文_abc.pdf');
    expect(new TextDecoder().decode(result.buffer)).toBe('%PDF-1.7\nbody');
  });

  it('falls back gracefully for unframed raw ArrayBuffer payloads', () => {
    const raw = new TextEncoder().encode('%PDF-1.4\nraw').buffer;
    const result = unpackCachedRemotePdf(raw);
    expect(result.cachedPath).toBeNull();
    expect(new TextDecoder().decode(result.buffer)).toBe('%PDF-1.4\nraw');
  });
});

describe('desktopAdapter (Web fallback mode)', () => {
  it('detects non-Tauri runtime cleanly', () => {
    expect(isTauriRuntime()).toBe(false);
    expect(desktopAdapter.isDesktop()).toBe(false);
  });

  it('performs postJson and getJson via fetch and supports cancelRequest', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/slow')) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const tags = await desktopAdapter.getJson<{ models: Array<{ name: string }> }>(
      'http://127.0.0.1:11434/api/tags',
      2000,
    );
    expect(tags.ok).toBe(true);
    expect(tags.data?.models[0].name).toBe('qwen2.5:7b');

    const reply = await desktopAdapter.postJson(
      'https://api.example.com/v1/chat/completions',
      { Authorization: 'Bearer test' },
      { model: 'demo' },
      { timeoutMs: 5000, requestId: 'web-post-1' },
    );
    expect(reply.ok).toBe(true);
    expect(reply.status).toBe(200);

    const pending = desktopAdapter.postJson(
      'https://api.example.com/slow',
      {},
      {},
      { timeoutMs: 5000, requestId: 'web-cancel-1' },
    );
    await desktopAdapter.cancelRequest('web-cancel-1');
    await expect(pending).rejects.toThrow();
  });

  it('streams OpenAI SSE and Ollama NDJSON chunks in web fallback postSse', async () => {
    const encoder = new TextEncoder();
    const ssePayload = [
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n',
      'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"，世界"}}]}\n',
      'data: [DONE]\n',
    ].join('');

    globalThis.fetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(ssePayload.slice(0, 62)));
          controller.enqueue(encoder.encode(ssePayload.slice(62)));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as typeof fetch;

    const chunks: string[] = [];
    await desktopAdapter.postSse(
      'https://api.example.com/v1/chat/completions',
      {},
      { stream: true },
      (delta) => chunks.push(delta),
    );
    expect(chunks).toEqual(['你好', '，世界']);
  });

  it('handles explanations, translations clearing, and archive backup/restore with key stripping', async () => {
    await desktopAdapter.upsertPaper(sampleRecord);
    await desktopAdapter.putTranslations(
      sampleRecord.paperHash,
      'https://api.deepseek.com/v1',
      'deepseek-chat',
      'zh-CN',
      [{ blockHash: 'b1', translatedText: '译文一' }],
    );
    await desktopAdapter.putExplanation('exp-1', sampleRecord.paperHash, '**Explanation**');
    await desktopAdapter.setKv('preferences.v1', {
      theme: 'dark',
      translateProfile: { apiKey: 'sk-top-secret', model: 'deepseek-chat' },
    });

    expect(await desktopAdapter.getExplanation('exp-1')).toBe('**Explanation**');

    const safeArchive = await desktopAdapter.exportArchive(false);
    expect(safeArchive).not.toContain('sk-top-secret');
    const fullArchive = await desktopAdapter.exportArchive(true);
    expect(fullArchive).not.toContain('sk-top-secret');

    await desktopAdapter.clearTranslations(sampleRecord.paperHash);
    expect(
      await desktopAdapter.getTranslations(
        sampleRecord.paperHash,
        'https://api.deepseek.com/v1',
        'deepseek-chat',
        'zh-CN',
      ),
    ).toEqual({});

    const restored = await desktopAdapter.importArchive(safeArchive);
    expect(restored.papersImported).toBe(1);
    expect(restored.translationsImported).toBe(1);

    const prefsAfter = await desktopAdapter.getKv<{ translateProfile?: { apiKey?: string } }>(
      'preferences.v1',
    );
    // Existing local API key is preserved when importing a key-stripped archive
    expect(prefsAfter?.translateProfile?.apiKey).toBe('sk-top-secret');
  });

  it('preserves canvas pin fields in stripPinForStorage and round-trips per-paper canvas state', async () => {
    const stripped = stripPinForStorage({
      id: 'fig-1',
      assetKey: 'figure:1',
      kind: 'figure',
      title: 'Figure 1',
      subtitle: 'Model architecture',
      textPreview: 'Encoder-decoder stack',
      pageNumber: 3,
      imageUrl: 'data:image/png;base64,TRANSIENT',
      originalImageUrl: 'data:image/png;base64,ORIG_TRANSIENT',
      previewStatus: 'restoring',
      cropRect: { x: 0.1, y: 0.2, width: 0.7, height: 0.3 },
      originalCropRect: { x: 0.1, y: 0.2, width: 0.7, height: 0.3 },
      collapsed: false,
      createdAt: 123456,
      canvasX: 420,
      canvasY: 280,
      canvasWidth: 320,
      canvasZ: 15,
      sticky: true,
      groupId: 'group-1',
      noteText: 'Key residual path',
      paperHash: 'hash-attention',
      paperTitle: 'Attention.pdf',
    });

    expect(stripped).toMatchObject({
      id: 'fig-1',
      assetKey: 'figure:1',
      canvasX: 420,
      canvasY: 280,
      canvasWidth: 320,
      canvasZ: 15,
      sticky: true,
      groupId: 'group-1',
      noteText: 'Key residual path',
      paperHash: 'hash-attention',
      paperTitle: 'Attention.pdf',
    });
    expect('imageUrl' in stripped).toBe(false);
    expect('originalImageUrl' in stripped).toBe(false);
    expect('previewStatus' in stripped).toBe(false);

    await desktopAdapter.saveCanvasState('hash-attention', {
      edges: [
        {
          id: 'edge-1',
          fromId: 'fig-1',
          fromPort: 'r',
          toId: 'eq-1',
          toPort: 'l',
          label: 'derives',
        },
      ],
      groups: [
        {
          id: 'group-1',
          title: 'Attention Block',
          x: 20,
          y: 40,
          width: 640,
          height: 360,
        },
      ],
      viewport: { x: 112, y: 84, scale: 0.85 },
    });

    const loaded = await desktopAdapter.loadCanvasState('hash-attention');
    expect(loaded).toEqual({
      edges: [
        {
          id: 'edge-1',
          fromId: 'fig-1',
          fromPort: 'r',
          toId: 'eq-1',
          toPort: 'l',
          label: 'derives',
        },
      ],
      groups: [
        {
          id: 'group-1',
          title: 'Attention Block',
          x: 20,
          y: 40,
          width: 640,
          height: 360,
        },
      ],
      viewport: { x: 112, y: 84, scale: 0.85 },
    });

    await desktopAdapter.deletePaper('hash-attention');
    expect(await desktopAdapter.loadCanvasState('hash-attention')).toBeNull();
  });
});

describe('desktopAdapter (Tauri runtime mocked __TAURI_INTERNALS__)', () => {
  beforeEach(() => {
    (globalThis as { window: { __TAURI_INTERNALS__?: unknown } }).window.__TAURI_INTERNALS__ = {
      invoke: mockInvoke,
    };
  });

  it('wires postJson, getJson, cancelRequest, and AbortSignal to Rust commands', async () => {
    expect(isTauriRuntime()).toBe(true);

    mockInvoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === 'http_get_json') {
        return {
          status: 200,
          ok: true,
          body: JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }),
        };
      }
      if (cmd === 'http_post_json') {
        return { status: 200, ok: true, body: JSON.stringify({ echoed: args.requestId }) };
      }
      if (cmd === 'cancel_http_request') {
        return true;
      }
      return null;
    });

    const getRes = await desktopAdapter.getJson<{ models: Array<{ name: string }> }>(
      'http://127.0.0.1:11434/api/tags',
      300,
    );
    expect(getRes.ok).toBe(true);
    expect(getRes.data?.models[0].name).toBe('qwen2.5:7b');
    expect(mockInvoke).toHaveBeenCalledWith(
      'http_get_json',
      { url: 'http://127.0.0.1:11434/api/tags', timeoutMs: 300 },
      undefined,
    );

    const postRes = await desktopAdapter.postJson(
      'https://api.deepseek.com/v1/chat/completions',
      { Authorization: 'Bearer sk-test' },
      { model: 'deepseek-chat' },
      { timeoutMs: 12_000, requestId: 'req-42' },
    );
    expect(postRes.ok).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith(
      'http_post_json',
      {
        url: 'https://api.deepseek.com/v1/chat/completions',
        headers: { Authorization: 'Bearer sk-test' },
        body: JSON.stringify({ model: 'deepseek-chat' }),
        timeoutMs: 12_000,
        requestId: 'req-42',
      },
      undefined,
    );

    await desktopAdapter.cancelRequest('req-42');
    expect(mockInvoke).toHaveBeenCalledWith(
      'cancel_http_request',
      { requestId: 'req-42' },
      undefined,
    );
  });

  it('streams postSse via refpin://sse-chunk and cancels on AbortSignal', async () => {
    const listeners = new Map<string, (event: { payload: SseChunkPayload }) => void>();
    const unlistenSpy = vi.fn();

    mockListen.mockImplementation(
      async (eventName: string, handler: (event: { payload: SseChunkPayload }) => void) => {
        listeners.set(eventName, handler);
        return unlistenSpy;
      },
    );

    mockInvoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === 'http_post_sse') {
        const handler = listeners.get(SSE_CHUNK_EVENT);
        const reqId = String(args.requestId);
        // Unrelated request event must be ignored
        handler?.({ payload: { requestId: 'other-req', chunk: 'NOISE', done: false } });
        handler?.({ payload: { requestId: reqId, chunk: 'Part 1 ', done: false } });
        handler?.({ payload: { requestId: reqId, chunk: 'Part 2', done: false } });
        handler?.({ payload: { requestId: reqId, chunk: '', done: true } });
      }
      return undefined;
    });

    const received: string[] = [];
    await desktopAdapter.postSse(
      'https://api.deepseek.com/v1/chat/completions',
      {},
      { stream: true },
      (delta) => received.push(delta),
      { requestId: 'sse-1', timeoutMs: 15_000 },
    );

    expect(received).toEqual(['Part 1 ', 'Part 2']);
    expect(unlistenSpy).toHaveBeenCalledTimes(1);

    // Verify AbortSignal triggers cancel_http_request once http_post_sse is in flight
    const controller = new AbortController();
    let rejectInvoke!: (err: Error) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'http_post_sse') {
        markStarted();
        return new Promise((_, reject) => {
          rejectInvoke = reject;
        });
      }
      if (cmd === 'cancel_http_request') {
        rejectInvoke(new Error('Request cancelled'));
        return Promise.resolve(true);
      }
      return Promise.resolve(null);
    });

    const streamPromise = desktopAdapter.postSse(
      'https://api.deepseek.com/v1/chat/completions',
      {},
      { stream: true },
      () => {},
      { requestId: 'sse-abort', signal: controller.signal },
    );
    await started;
    controller.abort();

    await expect(streamPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockInvoke).toHaveBeenCalledWith(
      'cancel_http_request',
      { requestId: 'sse-abort' },
      undefined,
    );
  });

  it('sends raw Uint8Array binary IPC with URI-encoded x-export-path on saveExportFile', async () => {
    const savePath = 'C:\\Users\\Zero\\论文笔记.zip';
    mockInvoke.mockResolvedValueOnce(savePath).mockResolvedValue(undefined);

    const raw = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    const saved = await desktopAdapter.saveExportFile('notes.zip', raw, 'zip');

    expect(saved).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith('write_export_file', raw, {
      headers: {
        'x-export-path': encodeURIComponent(savePath),
        'x-export-path-encoding': 'uri',
      },
    });
  });

  it('routes scholar, library, recovery, proxy and cancellable download requests through IPC', async () => {
    const q = { title: 'Title', doi: '10.1234/paper' };
    const proxy = { mode: 'manual' as const, url: 'socks5h://127.0.0.1:1080' };
    const cfg = { watchedFolders: ['C:/Papers'], zoteroDirectory: null };
    mockInvoke.mockResolvedValue(null);
    await desktopAdapter.hydrateReferences('job', [q]);
    await desktopAdapter.cachedReference(q);
    await desktopAdapter.cancelHydration('job');
    await desktopAdapter.citationGraph(q, 'citations');
    await desktopAdapter.citationGraph(q, 'references');
    await desktopAdapter.setLibraryConfig(cfg);
    await desktopAdapter.getLibraryConfig();
    await desktopAdapter.detectZotero();
    await desktopAdapter.scanLibrary(true);
    await desktopAdapter.setProxy(proxy);
    await desktopAdapter.testProxy(proxy);
    await desktopAdapter.getProxy();
    await desktopAdapter.listSnapshots();
    await desktopAdapter.restoreSnapshot('sync-1.db');
    await desktopAdapter.cancelDownload('dl');
    const pdf = new TextEncoder().encode('%PDF-1.7');
    mockInvoke.mockResolvedValue(packFramedCachedPdf('original.pdf', pdf));
    const result = await desktopAdapter.downloadPdf('dl', 'https://example.org/a.pdf', {
      doi: q.doi,
    });
    expect(result.cachedPath).toBe('original.pdf');
    expect(mockInvoke.mock.calls.map(([cmd, args]) => [cmd, args])).toEqual([
      ['backend_scholar_hydrate_references', { requestId: 'job', references: [q] }],
      ['backend_scholar_get_cached_reference', { reference: q }],
      ['backend_scholar_cancel_hydration', { requestId: 'job' }],
      ['backend_scholar_citations', { reference: q }],
      ['backend_scholar_references', { reference: q }],
      ['library_bridge_set_config', { config: cfg }],
      ['library_bridge_get_config', undefined],
      ['library_bridge_detect_zotero', undefined],
      ['library_bridge_scan', { watchedOnly: true }],
      ['http_set_proxy', { config: proxy }],
      ['http_test_proxy', { config: proxy }],
      ['http_get_proxy', undefined],
      ['sync_list_local_snapshots', undefined],
      ['sync_restore_local_snapshot', { name: 'sync-1.db' }],
      ['http_cancel_download', { requestId: 'dl' }],
      [
        'http_download_pdf_stream',
        { requestId: 'dl', url: 'https://example.org/a.pdf', doi: q.doi },
      ],
    ]);
  });

  it('wires fetchRemotePdfCached and SQLite v2 commands to Tauri backend', async () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\ncached');
    const framed = packFramedCachedPdf('C:/AppData/pdf_cache/abcd.pdf', pdfBytes);

    mockInvoke.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'fetch_remote_pdf_cached':
          return framed;
        case 'db_clear_translations':
          return undefined;
        case 'db_get_explanation':
          return 'Cached markdown';
        case 'db_put_explanation':
          return undefined;
        case 'db_export_archive':
          return '{"version":1,"papers":[]}';
        case 'db_import_archive':
          return { papersImported: 2, translationsImported: 12 };
        default:
          return null;
      }
    });

    const remote = await desktopAdapter.fetchRemotePdfCached('https://arxiv.org/pdf/1706.03762.pdf');
    expect(remote.cachedPath).toBe('C:/AppData/pdf_cache/abcd.pdf');
    expect(new TextDecoder().decode(remote.buffer)).toBe('%PDF-1.7\ncached');

    await desktopAdapter.clearTranslations('hash-1');
    expect(mockInvoke).toHaveBeenCalledWith(
      'db_clear_translations',
      { paperHash: 'hash-1' },
      undefined,
    );

    await desktopAdapter.clearTranslations();
    expect(mockInvoke).toHaveBeenCalledWith(
      'db_clear_translations',
      { paperHash: null },
      undefined,
    );

    await desktopAdapter.putExplanation('ek-1', 'hash-1', '# Notes');
    expect(mockInvoke).toHaveBeenCalledWith(
      'db_put_explanation',
      { cacheKey: 'ek-1', paperHash: 'hash-1', markdown: '# Notes' },
      undefined,
    );

    expect(await desktopAdapter.getExplanation('ek-1')).toBe('Cached markdown');
    expect(await desktopAdapter.exportArchive(false)).toBe('{"version":1,"papers":[]}');
    expect(mockInvoke).toHaveBeenCalledWith(
      'db_export_archive',
      { includeApiKey: false },
      undefined,
    );

    const imp = await desktopAdapter.importArchive('{"version":1,"papers":[]}');
    expect(imp).toEqual({ papersImported: 2, translationsImported: 12 });
    expect(mockInvoke).toHaveBeenCalledWith(
      'db_import_archive',
      { json: '{"version":1,"papers":[]}' },
      undefined,
    );
  });

  it('wires refpin-backend IPC commands and strips plaintext secrets from sync & layout payloads', async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'backend_get_credential_status':
          return {
            llmApiKey: true,
            externalParserToken: false,
            webdavPassword: true,
            syncE2ePassphrase: false,
          };
        case 'backend_sync_now':
          return {
            syncedAt: 1700000100000,
            papersMerged: 2,
            termsMerged: 3,
            translationsMerged: 5,
            conflictsResolved: 1,
            remoteEtag: '"etag-1"',
          };
        case 'backend_pdf_cache_stats':
          return { fileCount: 2, totalBytes: 1024, maxBytes: 536870912 };
        case 'backend_layout_parser_status':
          return { onnxCompiled: false, onnxModelReady: false, modelPath: 'C:/models/doclayout-yolo.onnx' };
        case 'backend_parse_page_layout':
          return { paperHash: 'p1', pageNumber: 1, engine: 'external_api', zones: [], elapsedMs: 12 };
        case 'http_get_json':
          return { status: 200, ok: true, body: '{"ok":true}' };
        default:
          return null;
      }
    });

    const credStatus = await desktopAdapter.getCredentialStatus();
    expect(credStatus.llmApiKey).toBe(true);
    expect(credStatus.webdavPassword).toBe(true);

    await desktopAdapter.setCredential('webdav_password', 'super-secret');
    expect(mockInvoke).toHaveBeenCalledWith(
      'backend_set_credential',
      { slot: 'webdav_password', secret: 'super-secret' },
      undefined,
    );

    await desktopAdapter.syncNow({
      mode: 'webdav',
      folderPath: '',
      webdavUrl: 'https://dav.example.com/refpin.snapshot',
      webdavUsername: 'zero',
      webdavPassword: 'MUST_NEVER_BE_SENT',
      encryptE2e: true,
      syncNotes: true,
      syncTranslations: true,
      syncPdfCache: false,
      lastSyncedAt: 123,
    });
    const syncCall = mockInvoke.mock.calls.find(([cmd]) => cmd === 'backend_sync_now');
    expect(syncCall).toBeTruthy();
    expect(JSON.stringify(syncCall?.[1])).not.toContain('MUST_NEVER_BE_SENT');
    expect((syncCall?.[1] as { config: Record<string, unknown> }).config).not.toHaveProperty(
      'webdavPassword',
    );

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    await desktopAdapter.parsePageLayout(
      {
        config: {
          engine: 'external_api',
          onnxModelReady: false,
          externalPreset: 'mineru',
          externalEndpoint: 'http://127.0.0.1:8000',
          autoSuggestComplexPages: true,
          ...({ externalApiKey: 'LEAK_CHECK' } as Record<string, unknown>),
        } as Parameters<typeof desktopAdapter.parsePageLayout>[0]['config'],
        paperHash: 'p1',
        pageNumber: 1,
        pageWidthPt: 612,
        pageHeightPt: 792,
      },
      png,
    );
    const layoutCall = mockInvoke.mock.calls.find(([cmd]) => cmd === 'backend_parse_page_layout');
    expect(layoutCall?.[1]).toBe(png);
    const headerJson = decodeURIComponent(
      (layoutCall?.[2] as { headers: Record<string, string> }).headers['x-layout-request'],
    );
    expect(headerJson).not.toContain('LEAK_CHECK');

    await desktopAdapter.getJson('http://127.0.0.1:8000/health', {
      timeoutMs: 3000,
      authSlot: 'external_parser_token',
    });
    expect(mockInvoke).toHaveBeenCalledWith(
      'http_get_json',
      {
        url: 'http://127.0.0.1:8000/health',
        timeoutMs: 3000,
        authSlot: 'external_parser_token',
      },
      undefined,
    );
  });

  it('passes page batches and ranked page hits across IPC without changing page numbering', async () => {
    const batch = [{pageNumber: 12, text: 'scaled dot-product attention 注意力机制'}];
    const hit = {paperId: 'p', paperTitle: 'p.pdf', pageNumber: 12, snippet: '<b>注意力机制</b>', score: -0.73};
    mockInvoke.mockResolvedValueOnce(1).mockResolvedValueOnce([hit]);
    expect(await desktopAdapter.indexPaperPages('p', batch)).toBe(1);
    expect(mockInvoke).toHaveBeenCalledWith('index_paper_pages', {paperId:'p', pages:batch}, undefined);
    expect(await desktopAdapter.searchPaperPages('注意力机制', 4)).toEqual([hit]);
    expect(mockInvoke).toHaveBeenCalledWith('search_paper_pages', {query:'注意力机制', limit:4}, undefined);
  });

  it('persists and loads first-class per-paper canvas entities through Tauri', async () => {
    const canvases = new Map<string, unknown>();
    mockInvoke.mockImplementation(async (cmd, args) => {
      if (cmd === "save_canvas") canvases.set(args.paperHash, args.state);
      if (cmd === "load_canvas") return canvases.get(args.paperHash);
    });

    const state = {
      edges: [{ id: 'e1', fromId: 'a', fromPort: 'r' as const, toId: 'b', toPort: 'l' as const }],
      groups: [{ id: 'g1', title: 'Core', x: 10, y: 20, width: 300, height: 220 }],
      viewport: { x: 50, y: 70, scale: 0.9 },
    };
    await desktopAdapter.saveCanvasState('paper-tauri-1', state);
    expect(mockInvoke).toHaveBeenCalledWith(
      'save_canvas',
      { paperHash: 'paper-tauri-1', state, previous: undefined },
      undefined,
    );

    const restored = await desktopAdapter.loadCanvasState('paper-tauri-1');
    expect(restored).toEqual(state);

    await desktopAdapter.saveCanvasState('paper-tauri-1', { ...state, edges: [] }, state);
    expect(mockInvoke).toHaveBeenCalledWith('delete_canvas_entities', {
      paperHash: 'paper-tauri-1', removed: { edges: ['e1'] }, viewport: state.viewport,
    }, undefined);
  });
});
