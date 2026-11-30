import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveBackupPayload, RecentPaperRecord } from '../../domain/desktop';
import { LocalizedError } from '../../i18n/core';
import { desktopAdapter } from '../../platform/desktopAdapter';
import type { Highlight, PinnedItem } from '../../types/paper';
import {
  buildArchiveBackup,
  buildArchiveFileName,
  MAX_ARCHIVE_BACKUP_BYTES,
  parseAndValidateArchiveBackup,
  restoreArchiveBackup,
  stripSensitiveKeys,
} from '../archiveBackup';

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
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const sampleRecord: RecentPaperRecord = {
  paperHash: 'sha256-attention-2017',
  filePath: 'C:/Papers/attention.pdf',
  fileName: 'Attention Is All You Need.pdf',
  sampleId: 'attention',
  numPages: 15,
  lastPage: 4,
  lastScrollTop: 1280,
  scale: 1.25,
  lastOpenedAt: 1_700_000_100_000,
  pinCount: 1,
};

const samplePin: PinnedItem = {
  id: 'fig-2',
  kind: 'figure',
  title: 'Figure 2',
  subtitle: 'Scaled Dot-Product Attention',
  pageNumber: 4,
  cropRect: { x: 0.1, y: 0.15, width: 0.8, height: 0.3 },
  createdAt: 1_700_000_050_000,
};

const sampleHighlight: Highlight = {
  id: 'hl-1',
  pageNumber: 2,
  rects: [{ x: 0.12, y: 0.4, width: 0.5, height: 0.02 }],
  text: 'Attention mechanisms have become an integral part of compelling sequence modeling.',
  color: 'amber',
  note: 'Core motivation',
  createdAt: 1_700_000_060_000,
  updatedAt: 1_700_000_060_000,
};

beforeEach(() => {
  vi.stubGlobal('window', { localStorage: createMemoryStorage() });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('archiveBackup service', () => {
  it('strips API keys by default from preferences and nested kv entries', async () => {
    const rawWithSecrets: ArchiveBackupPayload = {
      version: 1,
      exportedAt: 1_700_000_200_000,
      app: 'refpin-desktop',
      papers: [{ record: sampleRecord, pins: [samplePin], highlights: [sampleHighlight] }],
      translations: [
        {
          paperHash: sampleRecord.paperHash,
          providerKey: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          targetLang: 'zh-CN',
          blockHash: 'abc123def4567890',
          translatedText: '注意力机制已成为序列建模不可或缺的一部分。',
        },
      ],
      preferences: {
        theme: 'dark',
        keepFigureColor: true,
        translateProfile: {
          providerKind: 'openai_compat',
          apiBaseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-super-secret-key-do-not-leak',
          model: 'deepseek-chat',
          targetLang: 'zh-CN',
        },
      },
      kv: {
        'preferences.v1': {
          theme: 'dark',
          translateProfile: {
            apiKey: 'sk-nested-kv-secret',
            model: 'deepseek-chat',
          },
        },
      },
    };

    const exportSpy = vi
      .spyOn(desktopAdapter, 'exportArchive')
      .mockResolvedValue(JSON.stringify(rawWithSecrets));

    const safeBackup = await buildArchiveBackup();
    expect(exportSpy).toHaveBeenCalledWith(false);
    expect(safeBackup.preferences?.translateProfile?.apiKey).toBeUndefined();
    expect(safeBackup.preferences?.translateProfile?.model).toBe('deepseek-chat');
    expect(safeBackup.translations).toHaveLength(1);
    const serialized = JSON.stringify(safeBackup);
    expect(serialized).not.toContain('sk-super-secret-key-do-not-leak');
    expect(serialized).not.toContain('sk-nested-kv-secret');
  });

  it('keeps API keys private with the legacy opt-in flag and respects includeTranslations=false', async () => {
    const rawWithSecrets: ArchiveBackupPayload = {
      version: 1,
      exportedAt: 1_700_000_200_000,
      app: 'refpin-desktop',
      papers: [],
      translations: [
        {
          paperHash: sampleRecord.paperHash,
          providerKey: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          targetLang: 'zh-CN',
          blockHash: 'deadbeef00112233',
          translatedText: '译文',
        },
      ],
      preferences: {
        theme: 'sepia',
        translateProfile: {
          providerKind: 'openai_compat',
          apiBaseUrl: 'https://api.deepseek.com/v1',
          apiKey: 'sk-explicit-opt-in',
          model: 'deepseek-chat',
        },
      },
    };

    const exportSpy = vi
      .spyOn(desktopAdapter, 'exportArchive')
      .mockResolvedValue(JSON.stringify(rawWithSecrets));

    const backup = await buildArchiveBackup({ includeApiKey: true, includeTranslations: false });
    expect(exportSpy).toHaveBeenCalledWith(false);
    expect(backup.preferences?.translateProfile?.apiKey).toBeUndefined();
    expect(backup.translations).toBeUndefined();
  });

  it('round-trips papers, pins, highlights, translations, and preferences without clobbering existing local API key', async () => {
    await desktopAdapter.upsertPaper(sampleRecord);
    await desktopAdapter.savePins(sampleRecord.paperHash, [samplePin]);
    await desktopAdapter.saveHighlights(sampleRecord.paperHash, [sampleHighlight]);
    await desktopAdapter.setKv('preferences.v1', {
      theme: 'sepia',
      windowChromeStyle: 'mac',
      keepFigureColor: false,
      autoSyncEnabled: true,
      readingRulerEnabled: true,
      scholarLookupEnabled: true,
      translateProfile: {
        providerKind: 'openai_compat',
        apiBaseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-original-user-key',
        model: 'deepseek-chat',
        targetLang: 'zh-CN',
        concurrency: 4,
        useGlossaryPrompt: true,
        glossaryAutoUpdate: false,
      },
    });

    const exported = await buildArchiveBackup({ includeApiKey: false });
    expect(JSON.stringify(exported)).not.toContain('sk-original-user-key');
    exported.translations = [
      {
        paperHash: sampleRecord.paperHash,
        providerKey: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        targetLang: 'zh-CN',
        blockHash: 'blk-01',
        translatedText: '第一段译文',
      },
    ];

    // Simulate restoring onto a fresh device that already has its own API key configured
    window.localStorage.clear();
    await desktopAdapter.setKv('preferences.v1', {
      theme: 'light',
      translateProfile: {
        apiKey: 'sk-local-device-key',
        apiBaseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
      },
    });

    const restored = await restoreArchiveBackup(JSON.stringify(exported));
    expect(restored).toEqual({
      papersImported: 1,
      papersSkipped: 0,
      translationsImported: 1,
    });

    const loadedState = await desktopAdapter.loadPaperState(sampleRecord.paperHash);
    expect(loadedState.record?.fileName).toBe(sampleRecord.fileName);
    expect(loadedState.record?.lastPage).toBe(4);
    expect(loadedState.pins).toHaveLength(1);
    expect(loadedState.pins[0].id).toBe('fig-2');
    expect(loadedState.highlights).toHaveLength(1);
    expect(loadedState.highlights[0].note).toBe('Core motivation');

    const cachedTr = await desktopAdapter.getTranslations(
      sampleRecord.paperHash,
      'https://api.deepseek.com/v1',
      'deepseek-chat',
      'zh-CN',
    );
    expect(cachedTr['blk-01']).toBe('第一段译文');

    const prefs = await desktopAdapter.getKv<ArchiveBackupPayload['preferences']>('preferences.v1');
    expect(prefs?.theme).toBe('sepia');
    expect(prefs?.translateProfile?.glossaryAutoUpdate).toBe(false);
    expect(prefs?.windowChromeStyle).toBe('mac');
    expect(prefs?.keepFigureColor).toBe(false);
    expect(prefs?.translateProfile?.model).toBe('deepseek-chat');
    expect(prefs?.translateProfile?.apiKey).toBe('sk-local-device-key');

    // Re-importing an older timestamp for the same paper skips it cleanly
    const olderPayload: ArchiveBackupPayload = {
      ...exported,
      papers: [
        {
          ...exported.papers[0],
          record: { ...sampleRecord, lastOpenedAt: sampleRecord.lastOpenedAt - 5000, lastPage: 1 },
        },
      ],
      translations: [],
    };
    const secondRestore = await restoreArchiveBackup(JSON.stringify(olderPayload));
    expect(secondRestore.papersImported).toBe(0);
    expect(secondRestore.papersSkipped).toBe(1);
    expect((await desktopAdapter.loadPaperState(sampleRecord.paperHash)).record?.lastPage).toBe(4);
  });

  it('normalizes and imports upstream RefPin readingBackup v1 format', async () => {
    const upstreamJson = JSON.stringify({
      version: 1,
      exportedAt: 1_700_000_500_000,
      archives: [
        {
          paperHash: 'upstream-resnet-hash',
          fileName: 'Deep Residual Learning.pdf',
          numPages: 12,
          lastPage: 5,
          lastScrollTop: 420,
          scale: 1.1,
          lastOpenedAt: 1_700_000_400_000,
          hasCachedPdf: false,
          pinnedItems: [samplePin],
          highlights: [sampleHighlight],
        },
      ],
      settings: {
        theme: 'dark',
        readingRulerEnabled: true,
      },
      translateConfig: {
        endpoint: 'https://api.siliconflow.cn/v1',
        model: 'Qwen/Qwen2.5-7B-Instruct',
        targetLanguage: 'zh-CN',
      },
    });

    const result = await restoreArchiveBackup(upstreamJson);
    expect(result.papersImported).toBe(1);
    expect(result.papersSkipped).toBe(0);

    const loaded = await desktopAdapter.loadPaperState('upstream-resnet-hash');
    expect(loaded.record?.fileName).toBe('Deep Residual Learning.pdf');
    expect(loaded.record?.lastPage).toBe(5);
    expect(loaded.pins).toHaveLength(1);
    expect(loaded.highlights).toHaveLength(1);

    const prefs = await desktopAdapter.getKv<ArchiveBackupPayload['preferences']>('preferences.v1');
    expect(prefs?.theme).toBe('dark');
    expect(prefs?.readingRulerEnabled).toBe(true);
    expect(prefs?.translateProfile?.apiBaseUrl).toBe('https://api.siliconflow.cn/v1');
  });

  it('rejects malformed JSON, unsupported versions, invalid schemas, and oversized payloads', async () => {
    const importSpy = vi.spyOn(desktopAdapter, 'importArchive');

    const badInputs = [
      '',
      '   ',
      '{not valid json',
      'null',
      '[]',
      '"hello"',
      JSON.stringify({ version: 2, papers: [] }),
      JSON.stringify({ version: 1, app: 'unknown-app', papers: [] }),
      JSON.stringify({ version: 1, papers: 'not-an-array' }),
      JSON.stringify({ version: 1, papers: [{ record: { paperHash: '' } }] }),
      JSON.stringify({
        version: 1,
        papers: [{ record: sampleRecord, pins: [{ id: 'p1', kind: 'bogus', title: 'X', pageNumber: 1 }] }],
      }),
      JSON.stringify({
        version: 1,
        papers: [
          {
            record: sampleRecord,
            pins: [],
            highlights: [{ id: 'h1', pageNumber: 1, rects: [], text: 'hi', color: 'purple' }],
          },
        ],
      }),
      JSON.stringify({
        version: 1,
        papers: [],
        translations: [{ paperHash: 'x', blockHash: '' }],
      }),
      JSON.stringify({
        version: 1,
        papers: [],
        preferences: { theme: 'neon-pink' },
      }),
    ];

    for (const input of badInputs) {
      await expect(restoreArchiveBackup(input)).rejects.toBeInstanceOf(LocalizedError);
    }

    // Oversized payload (> 64 MiB) rejected cleanly before JSON.parse
    const oversized = 'a'.repeat(MAX_ARCHIVE_BACKUP_BYTES + 1);
    await expect(restoreArchiveBackup(oversized)).rejects.toSatisfy(
      (err: unknown) => err instanceof LocalizedError && err.uiMessage.key === 'backup.tooLarge',
    );

    expect(importSpy).not.toHaveBeenCalled();
  });

  it('strips prototype-pollution keys, stringified kv API keys, and handles ISO exportedAt', () => {
    const raw =
      '{"version":1,"exportedAt":"2026-11-05T12:00:00.000Z","app":"refpin-desktop","papers":[],"kv":{"__proto__":{"polluted":true},"safe":"ok","preferences.v1":"{\\"theme\\":\\"dark\\",\\"translateProfile\\":{\\"apiKey\\":\\"sk-stringified-secret\\",\\"model\\":\\"deepseek-chat\\"}}"}}';
    const parsed = parseAndValidateArchiveBackup(raw);
    expect(parsed.exportedAt).toBe(Date.parse('2026-11-05T12:00:00.000Z'));
    expect(Object.prototype.hasOwnProperty.call(parsed.kv ?? {}, '__proto__')).toBe(false);
    expect((parsed.kv as Record<string, unknown>).safe).toBe('ok');
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

    const scrubbed = stripSensitiveKeys({
      ...parsed,
      preferences: { translateProfile: { apiKey: 'sk-abc', model: 'm' } },
    });
    expect(scrubbed.preferences?.translateProfile?.apiKey).toBeUndefined();
    expect(JSON.stringify(scrubbed)).not.toContain('sk-stringified-secret');
    expect(JSON.stringify(scrubbed)).toContain('deepseek-chat');
    expect(buildArchiveFileName(new Date(2026, 10, 5))).toBe('refpin-archive-2026-11-05.json');
  });
});
