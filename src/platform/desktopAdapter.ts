import type { Highlight, PersistedPinnedItem, PinnedItem } from '../types/paper';
import type { RecentPaperRecord } from '../domain/desktop';

export interface HttpJsonReply {
  status: number;
  ok: boolean;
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
    timeoutMs = 30_000,
  ): Promise<HttpJsonReply> {
    const serialized = JSON.stringify(body);
    if (isTauriRuntime()) {
      return tauriInvoke<HttpJsonReply>('http_post_json', {
        url,
        headers,
        body: serialized,
        timeoutMs,
      });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: serialized,
        signal: controller.signal,
      });
      return { status: res.status, ok: res.ok, body: await res.text() };
    } finally {
      clearTimeout(timer);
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
};
