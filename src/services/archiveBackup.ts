import type {
  ArchiveBackupPaper,
  ArchiveBackupPayload,
  ArchiveBackupTranslation,
  RecentPaperRecord,
  Theme,
  TranslateProfile,
  TranslateProviderKind,
  TranslateTargetLang,
} from '../domain/desktop';
import { LocalizedError, message } from '../i18n/core';
import { desktopAdapter } from '../platform/desktopAdapter';
import type { Highlight, NormalizedRect, PersistedPinnedItem } from '../types/paper';

export const MAX_ARCHIVE_BACKUP_BYTES = 64 * 1024 * 1024;
const PREFS_KV_KEY = 'preferences.v1';
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_THEMES = new Set<Theme>(['light', 'sepia', 'dark']);
const VALID_HIGHLIGHT_COLORS = new Set<Highlight['color']>(['amber', 'green', 'blue', 'rose']);
const VALID_PROVIDER_KINDS = new Set<TranslateProviderKind>([
  'openai_compat',
  'ollama',
  'deterministic_eval',
]);
const VALID_TARGET_LANGS = new Set<TranslateTargetLang>(['zh-CN', 'en']);
const VALID_PIN_KINDS = new Set<PersistedPinnedItem['kind']>([
  'figure',
  'table',
  'equation',
  'algorithm',
  'theorem',
  'section',
  'reference',
  'snip',
  'glossary',
]);

export interface BuildArchiveOptions {
  includeApiKey?: boolean;
  includeTranslations?: boolean;
}

export interface RestoreArchiveResult {
  papersImported: number;
  papersSkipped: number;
  translationsImported: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function stripForbiddenKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripForbiddenKeys);
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    clean[key] = stripForbiddenKeys(value[key]);
  }
  return clean;
}

function scrubApiKeysDeep(value: unknown): unknown {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      trimmed.startsWith('{') &&
      trimmed.endsWith('}') &&
      (trimmed.includes('"apiKey"') || trimmed.includes('"api_key"'))
    ) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        return JSON.stringify(scrubApiKeysDeep(parsed));
      } catch {
        return value;
      }
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(scrubApiKeysDeep);
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    if (key === 'apiKey' || key === 'api_key') continue;
    clean[key] = scrubApiKeysDeep(value[key]);
  }
  return clean;
}

function sanitizeNormalizedRect(raw: unknown): NormalizedRect | null {
  if (!isPlainObject(raw)) return null;
  if (
    !isFiniteNumber(raw.x) ||
    !isFiniteNumber(raw.y) ||
    !isFiniteNumber(raw.width) ||
    !isFiniteNumber(raw.height)
  ) {
    return null;
  }
  return {
    x: raw.x,
    y: raw.y,
    width: raw.width,
    height: raw.height,
  };
}

function validatePin(raw: unknown): PersistedPinnedItem {
  if (!isPlainObject(raw)) {
    throw new LocalizedError(message('backup.invalid'));
  }
  if (
    !isNonEmptyString(raw.id) ||
    typeof raw.kind !== 'string' ||
    !VALID_PIN_KINDS.has(raw.kind as PersistedPinnedItem['kind']) ||
    typeof raw.title !== 'string' ||
    !isFiniteNumber(raw.pageNumber)
  ) {
    throw new LocalizedError(message('backup.invalid'));
  }
  const cropRect = raw.cropRect !== undefined ? sanitizeNormalizedRect(raw.cropRect) : undefined;
  if (raw.cropRect !== undefined && cropRect === null) {
    throw new LocalizedError(message('backup.invalid'));
  }
  const originalCropRect =
    raw.originalCropRect !== undefined ? sanitizeNormalizedRect(raw.originalCropRect) : undefined;
  if (raw.originalCropRect !== undefined && originalCropRect === null) {
    throw new LocalizedError(message('backup.invalid'));
  }

  const item: PersistedPinnedItem = {
    id: raw.id,
    kind: raw.kind as PersistedPinnedItem['kind'],
    title: raw.title,
    pageNumber: raw.pageNumber,
    createdAt: isFiniteNumber(raw.createdAt) ? raw.createdAt : 0,
  };
  if (typeof raw.automaticTitle === 'boolean') item.automaticTitle = raw.automaticTitle;
  if (typeof raw.subtitle === 'string') item.subtitle = raw.subtitle;
  if (typeof raw.textPreview === 'string') item.textPreview = raw.textPreview;
  if (cropRect) item.cropRect = cropRect;
  if (originalCropRect) item.originalCropRect = originalCropRect;
  if (typeof raw.collapsed === 'boolean') item.collapsed = raw.collapsed;
  if (isPlainObject(raw.reference)) {
    item.reference = stripForbiddenKeys(raw.reference) as PersistedPinnedItem['reference'];
  }
  return item;
}

function validateHighlight(raw: unknown): Highlight {
  if (!isPlainObject(raw)) {
    throw new LocalizedError(message('backup.invalid'));
  }
  if (
    !isNonEmptyString(raw.id) ||
    !isFiniteNumber(raw.pageNumber) ||
    !Array.isArray(raw.rects) ||
    typeof raw.text !== 'string' ||
    typeof raw.color !== 'string' ||
    !VALID_HIGHLIGHT_COLORS.has(raw.color as Highlight['color'])
  ) {
    throw new LocalizedError(message('backup.invalid'));
  }
  const rects: NormalizedRect[] = [];
  for (const r of raw.rects) {
    const clean = sanitizeNormalizedRect(r);
    if (!clean) throw new LocalizedError(message('backup.invalid'));
    rects.push(clean);
  }
  if (raw.note !== undefined && typeof raw.note !== 'string') {
    throw new LocalizedError(message('backup.invalid'));
  }
  return {
    id: raw.id,
    pageNumber: raw.pageNumber,
    rects,
    text: raw.text,
    color: raw.color as Highlight['color'],
    ...(raw.note !== undefined ? { note: raw.note } : {}),
    createdAt: isFiniteNumber(raw.createdAt) ? raw.createdAt : 0,
    updatedAt: isFiniteNumber(raw.updatedAt) ? raw.updatedAt : 0,
  };
}

function validateRecord(raw: Record<string, unknown>, fallbackPinCount: number): RecentPaperRecord {
  if (!isNonEmptyString(raw.paperHash) || !isNonEmptyString(raw.fileName)) {
    throw new LocalizedError(message('backup.invalid'));
  }
  if (raw.filePath !== undefined && raw.filePath !== null && typeof raw.filePath !== 'string') {
    throw new LocalizedError(message('backup.invalid'));
  }
  if (raw.sampleId !== undefined && raw.sampleId !== null && typeof raw.sampleId !== 'string') {
    throw new LocalizedError(message('backup.invalid'));
  }

  const numPages = raw.numPages === undefined ? 0 : raw.numPages;
  const lastPage = raw.lastPage === undefined ? 1 : raw.lastPage;
  const lastScrollTop = raw.lastScrollTop === undefined ? 0 : raw.lastScrollTop;
  const scale = raw.scale === undefined ? 1.25 : raw.scale;
  const lastOpenedAt = raw.lastOpenedAt === undefined ? 0 : raw.lastOpenedAt;
  const pinCount = raw.pinCount === undefined ? fallbackPinCount : raw.pinCount;

  if (
    !isFiniteNumber(numPages) ||
    !isFiniteNumber(lastPage) ||
    !isFiniteNumber(lastScrollTop) ||
    !isFiniteNumber(scale) ||
    !isFiniteNumber(lastOpenedAt) ||
    !isFiniteNumber(pinCount)
  ) {
    throw new LocalizedError(message('backup.invalid'));
  }

  return {
    paperHash: raw.paperHash,
    filePath: typeof raw.filePath === 'string' ? raw.filePath : null,
    fileName: raw.fileName,
    sampleId: typeof raw.sampleId === 'string' ? raw.sampleId : null,
    numPages,
    lastPage,
    lastScrollTop,
    scale,
    lastOpenedAt,
    pinCount,
  };
}

function validatePaperEntry(raw: unknown): ArchiveBackupPaper {
  if (!isPlainObject(raw)) {
    throw new LocalizedError(message('backup.invalid'));
  }

  // Desktop ArchiveBackupPaper shape: { record, pins, highlights }
  if (isPlainObject(raw.record)) {
    if (raw.pins !== undefined && !Array.isArray(raw.pins)) {
      throw new LocalizedError(message('backup.invalid'));
    }
    if (raw.highlights !== undefined && !Array.isArray(raw.highlights)) {
      throw new LocalizedError(message('backup.invalid'));
    }
    const pins = Array.isArray(raw.pins) ? raw.pins.map(validatePin) : [];
    const highlights = Array.isArray(raw.highlights) ? raw.highlights.map(validateHighlight) : [];
    const record = validateRecord(raw.record, pins.length);
    return { record, pins, highlights };
  }

  // Upstream RefPin readingBackup / PaperArchive flat shape
  if (raw.pinnedItems !== undefined && !Array.isArray(raw.pinnedItems)) {
    throw new LocalizedError(message('backup.invalid'));
  }
  if (raw.pins !== undefined && !Array.isArray(raw.pins)) {
    throw new LocalizedError(message('backup.invalid'));
  }
  if (raw.highlights !== undefined && !Array.isArray(raw.highlights)) {
    throw new LocalizedError(message('backup.invalid'));
  }
  const rawPins = Array.isArray(raw.pinnedItems)
    ? raw.pinnedItems
    : Array.isArray(raw.pins)
      ? raw.pins
      : [];
  const pins = rawPins.map(validatePin);
  const highlights = Array.isArray(raw.highlights) ? raw.highlights.map(validateHighlight) : [];
  const record = validateRecord(raw, pins.length);
  return { record, pins, highlights };
}

function validateTranslation(raw: unknown): ArchiveBackupTranslation {
  if (!isPlainObject(raw)) {
    throw new LocalizedError(message('backup.invalid'));
  }
  if (
    !isNonEmptyString(raw.paperHash) ||
    !isNonEmptyString(raw.providerKey) ||
    !isNonEmptyString(raw.model) ||
    !isNonEmptyString(raw.targetLang) ||
    !isNonEmptyString(raw.blockHash) ||
    typeof raw.translatedText !== 'string'
  ) {
    throw new LocalizedError(message('backup.invalid'));
  }
  return {
    paperHash: raw.paperHash,
    providerKey: raw.providerKey,
    model: raw.model,
    targetLang: raw.targetLang,
    blockHash: raw.blockHash,
    translatedText: raw.translatedText,
  };
}

function validateTranslateProfile(raw: unknown): Partial<TranslateProfile> {
  if (!isPlainObject(raw)) {
    throw new LocalizedError(message('backup.invalid'));
  }
  const result: Partial<TranslateProfile> = {};
  if (raw.providerKind !== undefined) {
    if (
      typeof raw.providerKind !== 'string' ||
      !VALID_PROVIDER_KINDS.has(raw.providerKind as TranslateProviderKind)
    ) {
      throw new LocalizedError(message('backup.invalid'));
    }
    result.providerKind = raw.providerKind as TranslateProviderKind;
  }
  const baseUrl = raw.apiBaseUrl ?? raw.endpoint;
  if (baseUrl !== undefined) {
    if (typeof baseUrl !== 'string') throw new LocalizedError(message('backup.invalid'));
    result.apiBaseUrl = baseUrl;
  }
  if (raw.apiKey !== undefined) {
    if (typeof raw.apiKey !== 'string') throw new LocalizedError(message('backup.invalid'));
    if (raw.apiKey.length > 0) result.apiKey = raw.apiKey;
  }
  if (raw.model !== undefined) {
    if (typeof raw.model !== 'string') throw new LocalizedError(message('backup.invalid'));
    result.model = raw.model;
  }
  const targetLang = raw.targetLang ?? raw.targetLanguage;
  if (targetLang !== undefined) {
    if (
      typeof targetLang !== 'string' ||
      !VALID_TARGET_LANGS.has(targetLang as TranslateTargetLang)
    ) {
      throw new LocalizedError(message('backup.invalid'));
    }
    result.targetLang = targetLang as TranslateTargetLang;
  }
  if (raw.concurrency !== undefined) {
    if (!isFiniteNumber(raw.concurrency)) throw new LocalizedError(message('backup.invalid'));
    result.concurrency = Math.min(5, Math.max(1, Math.round(raw.concurrency)));
  }
  if (raw.glossaryAutoUpdate !== undefined) {
    if (typeof raw.glossaryAutoUpdate !== 'boolean') throw new LocalizedError(message('backup.invalid'));
    result.glossaryAutoUpdate = raw.glossaryAutoUpdate;
  }
  if (raw.useGlossaryPrompt !== undefined) {
    if (typeof raw.useGlossaryPrompt !== 'boolean') {
      throw new LocalizedError(message('backup.invalid'));
    }
    result.useGlossaryPrompt = raw.useGlossaryPrompt;
  }
  if (raw.stressFactor !== undefined) {
    if (!isFiniteNumber(raw.stressFactor)) throw new LocalizedError(message('backup.invalid'));
    result.stressFactor = raw.stressFactor;
  }
  return result;
}

function validatePreferences(
  rawPrefs: unknown,
  fallbackTranslateConfig?: unknown,
): ArchiveBackupPayload['preferences'] {
  if (rawPrefs === undefined && fallbackTranslateConfig === undefined) return undefined;
  if (rawPrefs !== undefined && !isPlainObject(rawPrefs)) {
    throw new LocalizedError(message('backup.invalid'));
  }

  const source = (rawPrefs ?? {}) as Record<string, unknown>;
  const prefs: NonNullable<ArchiveBackupPayload['preferences']> = {};

  if (source.theme !== undefined) {
    if (typeof source.theme !== 'string' || !VALID_THEMES.has(source.theme as Theme)) {
      throw new LocalizedError(message('backup.invalid'));
    }
    prefs.theme = source.theme as Theme;
  }

  if (source.windowChromeStyle === 'windows' || source.windowChromeStyle === 'mac') {
    prefs.windowChromeStyle = source.windowChromeStyle;
  }

  for (const boolKey of [
    'autoSyncEnabled',
    'readingRulerEnabled',
    'scholarLookupEnabled',
    'keepFigureColor',
  ] as const) {
    if (source[boolKey] !== undefined) {
      if (typeof source[boolKey] !== 'boolean') {
        throw new LocalizedError(message('backup.invalid'));
      }
      prefs[boolKey] = source[boolKey] as boolean;
    }
  }

  const rawProfile = source.translateProfile ?? fallbackTranslateConfig;
  if (rawProfile !== undefined) {
    prefs.translateProfile = validateTranslateProfile(rawProfile);
  }

  return Object.keys(prefs).length > 0 ? prefs : undefined;
}

/**
 * Returns a cloned ArchiveBackupPayload with all API keys stripped from both
 * `preferences.translateProfile` and any nested `kv` entries.
 */
export function stripSensitiveKeys(payload: ArchiveBackupPayload): ArchiveBackupPayload {
  const next: ArchiveBackupPayload = {
    version: payload.version,
    exportedAt: payload.exportedAt,
    app: payload.app,
    papers: payload.papers,
  };

  if (payload.translations !== undefined) {
    next.translations = payload.translations;
  }

  if (payload.preferences) {
    const { translateProfile, ...restPrefs } = payload.preferences;
    if (translateProfile) {
      const { apiKey: _removed, ...safeProfile } = translateProfile;
      next.preferences = {
        ...restPrefs,
        translateProfile: safeProfile,
      };
    } else {
      next.preferences = { ...restPrefs };
    }
  }

  if (payload.kv) {
    const portable: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload.kv)) {
      if (key.startsWith('canvas.state.')) portable[key] = scrubApiKeysDeep(value);
      if (key === PREFS_KV_KEY) {
        const prefs = validatePreferences(typeof value === 'string' ? JSON.parse(value) : value);
        if (prefs?.translateProfile) delete prefs.translateProfile.apiKey;
        if (prefs) portable[key] = prefs;
      }
    }
    next.kv = portable;
  }

  return next;
}

function assertBackupSizeWithinLimit(json: string): void {
  if (typeof json !== 'string' || json.trim().length === 0) {
    throw new LocalizedError(message('backup.invalid'));
  }
  // Fast upper-bound rejection before UTF-8 encoding huge strings.
  if (json.length > MAX_ARCHIVE_BACKUP_BYTES) {
    throw new LocalizedError(message('backup.tooLarge'));
  }
  // Exact UTF-8 byte-length check when multi-byte characters could push over 64 MiB.
  if (json.length > Math.floor(MAX_ARCHIVE_BACKUP_BYTES / 4)) {
    const bytes = new TextEncoder().encode(json).byteLength;
    if (bytes > MAX_ARCHIVE_BACKUP_BYTES) {
      throw new LocalizedError(message('backup.tooLarge'));
    }
  }
}

/**
 * Safely parses and validates either a RefPin Desktop v1 `ArchiveBackupPayload`
 * or an upstream RefPin v1 `readingBackup` JSON payload.
 */
export function parseAndValidateArchiveBackup(json: string): ArchiveBackupPayload {
  assertBackupSizeWithinLimit(json);

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new LocalizedError(message('backup.invalid'));
  }

  if (!isPlainObject(parsed)) {
    throw new LocalizedError(message('backup.invalid'));
  }

  if (parsed.version !== 1) {
    throw new LocalizedError(message('backup.invalid'));
  }

  if (
    parsed.app !== undefined &&
    parsed.app !== 'refpin-desktop' &&
    parsed.app !== 'refpin'
  ) {
    throw new LocalizedError(message('backup.invalid'));
  }

  const rawPapers = Array.isArray(parsed.papers)
    ? parsed.papers
    : Array.isArray(parsed.archives)
      ? parsed.archives
      : null;

  if (!rawPapers) {
    throw new LocalizedError(message('backup.invalid'));
  }

  let exportedAt = Date.now();
  if (parsed.exportedAt !== undefined) {
    if (isFiniteNumber(parsed.exportedAt)) {
      exportedAt = parsed.exportedAt;
    } else if (typeof parsed.exportedAt === 'string') {
      const parsedMs = Date.parse(parsed.exportedAt);
      if (!Number.isFinite(parsedMs)) {
        throw new LocalizedError(message('backup.invalid'));
      }
      exportedAt = parsedMs;
    } else {
      throw new LocalizedError(message('backup.invalid'));
    }
  }

  const papers = rawPapers.map(validatePaperEntry);

  let translations: ArchiveBackupTranslation[] | undefined;
  if (parsed.translations !== undefined) {
    if (!Array.isArray(parsed.translations)) {
      throw new LocalizedError(message('backup.invalid'));
    }
    translations = parsed.translations.map(validateTranslation);
  }

  const preferences = validatePreferences(
    parsed.preferences ?? parsed.settings,
    parsed.translateConfig ?? parsed.translation,
  );

  let kv: Record<string, unknown> | undefined;
  if (parsed.kv !== undefined) {
    if (!isPlainObject(parsed.kv)) {
      throw new LocalizedError(message('backup.invalid'));
    }
    kv = stripForbiddenKeys(parsed.kv) as Record<string, unknown>;
  }

  const normalized: ArchiveBackupPayload = {
    version: 1,
    exportedAt,
    app: 'refpin-desktop',
    papers,
  };
  if (translations !== undefined) normalized.translations = translations;
  if (preferences !== undefined) normalized.preferences = preferences;
  if (kv !== undefined) normalized.kv = kv;
  return normalized;
}

export async function buildArchiveBackup(
  opts?: BuildArchiveOptions,
): Promise<ArchiveBackupPayload> {

  const includeTranslations = opts?.includeTranslations !== false;

  const raw = await desktopAdapter.exportArchive(false);
  const validated = parseAndValidateArchiveBackup(raw);

  const payload = stripSensitiveKeys(validated);

  if (!includeTranslations) {
    const { translations: _omitted, ...withoutTranslations } = payload;
    return withoutTranslations;
  }

  return payload;
}

export function buildArchiveFileName(now = new Date()): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `refpin-archive-${yyyy}-${mm}-${dd}.json`;
}

export async function restoreArchiveBackup(json: string): Promise<RestoreArchiveResult> {
  const normalized = parseAndValidateArchiveBackup(json);

  // Snapshot existing local preferences before import so a key-stripped backup
  // never accidentally wipes an already-configured local API key.
  let previousPrefs: ArchiveBackupPayload['preferences'] | null = null;
  if (!desktopAdapter.isDesktop() && normalized.preferences) {
    try {
      previousPrefs = await desktopAdapter.getKv<ArchiveBackupPayload['preferences']>(PREFS_KV_KEY);
    } catch {
      previousPrefs = null;
    }
  }

  // Keep normalized business records and pass legacy settings to Rust for Keyring migration.
  const legacy = desktopAdapter.isDesktop() ? JSON.parse(json) : undefined;
  const result = await desktopAdapter.importArchive(JSON.stringify(legacy ? {
    ...normalized, preferences: legacy.preferences ?? normalized.preferences, kv: legacy.kv ?? normalized.kv,
  } : normalized));

  if (!desktopAdapter.isDesktop() && normalized.preferences) {
    try {
      const mergedProfile: Partial<TranslateProfile> | undefined =
        normalized.preferences.translateProfile || previousPrefs?.translateProfile
          ? {
              ...previousPrefs?.translateProfile,
              ...normalized.preferences.translateProfile,
              apiKey:
                normalized.preferences.translateProfile?.apiKey ||
                previousPrefs?.translateProfile?.apiKey ||
                '',
            }
          : undefined;

      const mergedPrefs: NonNullable<ArchiveBackupPayload['preferences']> = {
        ...previousPrefs,
        ...normalized.preferences,
        ...(mergedProfile ? { translateProfile: mergedProfile } : {}),
      };
      await desktopAdapter.setKv(PREFS_KV_KEY, mergedPrefs);
    } catch {
      // Paper/translation import already succeeded; do not fail the whole restore on KV write.
    }
  }

  const papersImported = Math.max(0, result.papersImported);
  const papersSkipped = Math.max(0, normalized.papers.length - papersImported);
  const translationsImported = Math.max(0, result.translationsImported);

  return {
    papersImported,
    papersSkipped,
    translationsImported,
  };
}
