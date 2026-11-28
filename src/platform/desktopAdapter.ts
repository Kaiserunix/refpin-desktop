import type { Highlight, PersistedPinnedItem, PinnedItem } from '../types/paper';
import type {
  ArchiveBackupPayload,
  HttpRequestOptions,
  RecentPaperRecord,
  RemotePdfPayload,
} from '../domain/desktop';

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

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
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
  };
}

const FALLBACK_PREFIX = 'refpin.desktop.fallback.';
const inFlightControllers = new Map<string, AbortController>();

function normalizeHttpOptions(optsOrTimeout?: number | HttpRequestOptions): {
  timeoutMs: number;
  requestId?: string;
  signal?: AbortSignal;
} {
  if (typeof optsOrTimeout === 'number') {
    return { timeoutMs: optsOrTimeout };
  }
  return {
    timeoutMs: optsOrTimeout?.timeoutMs ?? 30_000,
    requestId: optsOrTimeout?.requestId,
    signal: optsOrTimeout?.signal,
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

export const desktopAdapter = {
  isDesktop: isTauriRuntime,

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

  async readPdfFile(path: string): Promise<ArrayBuffer> {
    if (!isTauriRuntime()) {
      throw new Error('Filesystem reads require Tauri desktop runtime.');
    }
    return tauriInvoke<ArrayBuffer>('read_pdf_file', { path });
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
    const buffer = await this.fetchRemotePdf(url);
    return { buffer, cachedPath: null };
  },

  async saveExportFile(defaultName: string, data: Uint8Array, ext: string): Promise<boolean> {
    if (isTauriRuntime()) {
      const { save } = await import('@tauri-apps/plugin-dialog');
      const path = await save({
        defaultPath: defaultName,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      });
      if (!path) return false;
      await tauriInvoke<void>('write_export_file', { path, bytes: Array.from(data) });
      return true;
    }
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const blob = new Blob([copy.buffer], {
      type: ext === 'zip' ? 'application/zip' : 'text/markdown;charset=utf-8',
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
    const opts = normalizeHttpOptions(optsOrTimeout);
    const serialized = JSON.stringify(body);
    if (isTauriRuntime()) {
      return tauriInvoke<HttpJsonReply>('http_post_json', {
        url,
        headers,
        body: serialized,
        timeoutMs: opts.timeoutMs,
      });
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
    const resolved = normalizeHttpOptions(opts);
    const serialized = JSON.stringify(body);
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
        if (text) onChunk(text);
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
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const parsed = JSON.parse(payload) as {
              choices?: Array<{ delta?: { content?: string } }>;
              message?: { content?: string };
              response?: string;
            };
            const delta =
              parsed.choices?.[0]?.delta?.content ??
              parsed.message?.content ??
              parsed.response;
            if (delta) onChunk(delta);
          } catch {
            onChunk(payload);
          }
        }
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
  },

  async getJson<T = unknown>(url: string, timeoutMs = 5_000): Promise<HttpGetJsonReply<T>> {
    const { controller, cleanup } = createLinkedController({ timeoutMs });
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      const body = await res.text();
      let data: T | null = null;
      if (body) {
        try {
          data = JSON.parse(body) as T;
        } catch {
          data = null;
        }
      }
      return { status: res.status, ok: res.ok, data, body };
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
      await tauriInvoke<void>('db_upsert_paper', { record });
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
      await tauriInvoke<void>('db_delete_paper', { paperHash });
      return;
    }
    const rows = readLocal<RecentPaperRecord[]>('recent', []).filter(
      (r) => r.paperHash !== paperHash,
    );
    writeLocal('recent', rows);
  },

  async loadPaperState(paperHash: string): Promise<LoadedPaperState> {
    if (isTauriRuntime()) {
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

  async savePins(paperHash: string, items: PinnedItem[]): Promise<void> {
    const stripped = items.map(stripPinForStorage);
    if (isTauriRuntime()) {
      await tauriInvoke<void>('db_save_pins', {
        paperHash,
        items: stripped.map((item) => [item.id, JSON.stringify(item)] as [string, string]),
      });
      return;
    }
    writeLocal(`pins.${paperHash}`, stripped);
  },

  async saveHighlights(paperHash: string, items: Highlight[]): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke<void>('db_save_highlights', {
        paperHash,
        items: items.map((item) => [item.id, JSON.stringify(item)] as [string, string]),
      });
      return;
    }
    writeLocal(`highlights.${paperHash}`, items);
  },

  async getTranslations(
    paperHash: string,
    providerKey: string,
    model: string,
    targetLang: string,
  ): Promise<Record<string, string>> {
    if (isTauriRuntime()) {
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
      await tauriInvoke<void>('db_put_translations', {
        paperHash,
        providerKey,
        model,
        targetLang,
        entries,
      });
      return;
    }
    const key = `tr.${paperHash}.${providerKey}.${model}.${targetLang}`;
    const prev = readLocal<Record<string, string>>(key, {});
    for (const e of entries) prev[e.blockHash] = e.translatedText;
    writeLocal(key, prev);
  },

  async getKv<T>(key: string): Promise<T | null> {
    if (isTauriRuntime()) {
      const raw = await tauriInvoke<string | null>('db_get_kv', { key });
      if (!raw) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    }
    return readLocal<T | null>(`kv.${key}`, null);
  },

  async setKv(key: string, value: unknown): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke<void>('db_set_kv', { key, valueJson: JSON.stringify(value) });
      return;
    }
    writeLocal(`kv.${key}`, value);
  },

  async clearTranslations(paperHash?: string): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      const prefix = `${FALLBACK_PREFIX}tr.${paperHash ? `${paperHash}.` : ''}`;
      const toRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith(prefix)) toRemove.push(key);
      }
      for (const key of toRemove) window.localStorage.removeItem(key);
    } catch {
      // Ignore storage errors in browser fallback mode
    }
  },

  async getExplanation(cacheKey: string): Promise<string | null> {
    return readLocal<string | null>(`exp.${cacheKey}`, null);
  },

  async putExplanation(cacheKey: string, _paperHash: string, markdown: string): Promise<void> {
    writeLocal(`exp.${cacheKey}`, markdown);
  },

  async exportArchive(includeApiKey = false): Promise<string> {
    const recent = readLocal<RecentPaperRecord[]>('recent', []);
    const papers = recent.map((record) => ({
      record,
      pins: readLocal<PersistedPinnedItem[]>(`pins.${record.paperHash}`, []),
      highlights: readLocal<Highlight[]>(`highlights.${record.paperHash}`, []),
    }));
    const rawPrefs = readLocal<ArchiveBackupPayload['preferences'] | null>('kv.preferences.v1', null);
    const preferences = rawPrefs
      ? {
          ...rawPrefs,
          translateProfile: rawPrefs.translateProfile
            ? {
                ...rawPrefs.translateProfile,
                apiKey: includeApiKey ? rawPrefs.translateProfile.apiKey : '',
              }
            : undefined,
        }
      : undefined;
    const payload: ArchiveBackupPayload = {
      version: 1,
      exportedAt: Date.now(),
      app: 'refpin-desktop',
      papers,
      preferences,
    };
    return JSON.stringify(payload, null, 2);
  },

  async importArchive(
    json: string,
  ): Promise<{ papersImported: number; translationsImported: number }> {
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
    return { papersImported, translationsImported };
  },
};
