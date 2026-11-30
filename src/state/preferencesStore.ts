import { create } from 'zustand';
import {
  DEFAULT_ACADEMIC_SEARCH_CONFIG,
  DEFAULT_CLOUD_SYNC_CONFIG,
  DEFAULT_LAYOUT_PARSER_CONFIG,
  DEFAULT_TRANSLATE_PROFILE,
  type AcademicSearchConfig,
  type CloudSyncConfig,
  type CloudSyncMode,
  type CredentialStatus,
  type ExternalParserPreset,
  type LayoutEngineKind,
  type LayoutParserConfig,
  type RubyTermMode,
  type Theme,
  type TranslateProfile,
  type TranslateProviderKind,
  type TranslateViewMode,
  type WindowChromeStyle,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';

const DEFAULT_CREDENTIAL_STATUS: CredentialStatus = {
  llmApiKey: false,
  externalParserToken: false,
  webdavPassword: false,
  syncE2ePassphrase: false,
  semanticScholarApiKey: false,
};

import type { SchedulerConfig } from '../domain/intelligence';

interface PreferencesState {
  schedulerConfig: SchedulerConfig | null;
  theme: Theme;
  windowChromeStyle: WindowChromeStyle;
  keepFigureColor: boolean;
  autoSyncEnabled: boolean;
  readingRulerEnabled: boolean;
  scholarLookupEnabled: boolean;
  translateProfile: TranslateProfile;
  layoutParserConfig: LayoutParserConfig;
  academicSearchConfig: AcademicSearchConfig;
  cloudSyncConfig: CloudSyncConfig;
  credentialStatus: CredentialStatus;
  translateViewMode: TranslateViewMode;
  hydrated: boolean;

  hydrate: () => Promise<void>;
  refreshCredentialStatus: () => Promise<CredentialStatus>;
  setTheme: (theme: Theme) => void;
  setWindowChromeStyle: (style: WindowChromeStyle) => void;
  setKeepFigureColor: (on: boolean) => void;
  setAutoSyncEnabled: (enabled: boolean) => void;
  setReadingRulerEnabled: (enabled: boolean) => void;
  setScholarLookupEnabled: (enabled: boolean) => void;
  setTranslateProfile: (profile: TranslateProfile) => void;
  setLayoutParserConfig: (config: Partial<LayoutParserConfig>) => void;
  setAcademicSearchConfig: (config: Partial<AcademicSearchConfig>) => void;
  setCloudSyncConfig: (config: Partial<CloudSyncConfig>) => void;
  setRubyTermMode: (mode: RubyTermMode) => void;
  setTranslateViewMode: (mode: TranslateViewMode) => void;
}

const PREFS_KV_KEY = 'preferences.v1';

function isValidProviderKind(value: unknown): value is TranslateProviderKind {
  return value === 'openai_compat' || value === 'ollama' || value === 'deterministic_eval';
}

function isValidRubyTermMode(value: unknown): value is RubyTermMode {
  return value === 'smart' || value === 'underline' || value === 'all' || value === 'off';
}

function isValidLayoutEngine(value: unknown): value is LayoutEngineKind {
  return value === 'builtin' || value === 'local_onnx' || value === 'external_api';
}

function isValidExternalPreset(value: unknown): value is ExternalParserPreset {
  return value === 'mineru' || value === 'babeldoc' || value === 'docling' || value === 'custom';
}

function isValidCloudSyncMode(value: unknown): value is CloudSyncMode {
  return value === 'off' || value === 'folder' || value === 'webdav' || value === 's3';
}

function normalizeLayoutParserConfig(partial?: Partial<LayoutParserConfig>): LayoutParserConfig {
  const merged = { ...DEFAULT_LAYOUT_PARSER_CONFIG, ...partial };
  return {
    engine: isValidLayoutEngine(merged.engine) ? merged.engine : 'builtin',
    onnxModelReady: Boolean(merged.onnxModelReady),
    ...(merged.modelSha256 ? { modelSha256: merged.modelSha256 } : {}),
    ...(merged.modelMirrorUrl ? { modelMirrorUrl: merged.modelMirrorUrl.trim() } : {}),
    externalPreset: isValidExternalPreset(merged.externalPreset) ? merged.externalPreset : 'mineru',
    externalEndpoint: (merged.externalEndpoint ?? DEFAULT_LAYOUT_PARSER_CONFIG.externalEndpoint).trim(),
    externalApiKey: (merged.externalApiKey ?? '').trim(),
    autoSuggestComplexPages: merged.autoSuggestComplexPages ?? true,
  };
}

function normalizeAcademicSearchConfig(
  partial?: Partial<AcademicSearchConfig>,
): AcademicSearchConfig {
  const merged = { ...DEFAULT_ACADEMIC_SEARCH_CONFIG, ...partial };
  const ezproxyPrefix = (merged.ezproxyPrefix ?? '').trim();
  let safeEzproxy = '';
  if (ezproxyPrefix) {
    try {
      const parsed = new URL(ezproxyPrefix);
      if (parsed.protocol === 'https:') {
        safeEzproxy = ezproxyPrefix;
      }
    } catch {
      safeEzproxy = '';
    }
  }
  return {
    enabled: merged.enabled ?? true,
    contactEmail: (merged.contactEmail ?? '').trim().slice(0, 160),
    ezproxyPrefix: safeEzproxy,
    semanticScholarApiKey: (merged.semanticScholarApiKey ?? '').trim(),
  };
}

function safeS3Endpoint(endpoint?: string): string {
  if (!endpoint) return '';
  try {
    const url = new URL(endpoint.trim());
    return ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
      ? endpoint.trim()
      : '';
  } catch {
    return '';
  }
}

function normalizeCloudSyncConfig(partial?: Partial<CloudSyncConfig>): CloudSyncConfig {
  const merged = { ...DEFAULT_CLOUD_SYNC_CONFIG, ...partial };
  return {
    mode: isValidCloudSyncMode(merged.mode) ? merged.mode : 'off',
    autoSync: Boolean(merged.autoSync),
    s3: {
      endpoint: safeS3Endpoint(merged.s3?.endpoint),
      region: merged.s3?.region?.trim() || 'auto',
      prefix: merged.s3?.prefix?.trim() || '',
      bucket: merged.s3?.bucket?.trim() || '',
      pathStyle: merged.s3?.pathStyle ?? true,
    },
    folderPath: (merged.folderPath ?? '').trim(),
    webdavUrl: (merged.webdavUrl ?? '').trim(),
    webdavUsername: (merged.webdavUsername ?? '').trim(),
    webdavPassword: merged.webdavPassword ?? '',
    encryptE2e: Boolean(merged.encryptE2e),
    syncNotes: merged.syncNotes ?? true,
    syncTranslations: merged.syncTranslations ?? true,
    syncPdfCache: Boolean(merged.syncPdfCache),
    lastSyncedAt:
      typeof merged.lastSyncedAt === 'number' && Number.isFinite(merged.lastSyncedAt)
        ? merged.lastSyncedAt
        : null,
  };
}

function normalizeTranslateProfile(partial?: Partial<TranslateProfile>): TranslateProfile {
  const merged = {
    ...DEFAULT_TRANSLATE_PROFILE,
    ...partial,
  };
  const apiBaseUrl = (merged.apiBaseUrl ?? DEFAULT_TRANSLATE_PROFILE.apiBaseUrl).trim();
  const inferredKind: TranslateProviderKind = /^https?:\/\/(?:127\.0\.0\.1|localhost):11434\b/i.test(
    apiBaseUrl,
  )
    ? 'ollama'
    : 'openai_compat';
  const providerKind = isValidProviderKind(partial?.providerKind)
    ? partial.providerKind
    : inferredKind;
  const rubyTermMode: RubyTermMode = isValidRubyTermMode(merged.rubyTermMode)
    ? merged.rubyTermMode
    : (DEFAULT_TRANSLATE_PROFILE.rubyTermMode ?? 'smart');
  return {
    ...merged,
    providerKind,
    apiBaseUrl,
    apiKey: (merged.apiKey ?? '').trim(),
    model: (merged.model ?? DEFAULT_TRANSLATE_PROFILE.model).trim(),
    stressFactor:
      typeof merged.stressFactor === 'number' && Number.isFinite(merged.stressFactor)
        ? merged.stressFactor
        : DEFAULT_TRANSLATE_PROFILE.stressFactor,
    polishMode: merged.polishMode === 'off' || merged.polishMode === 'strong' ? merged.polishMode : 'fast',
    streamingTranslationEnabled: merged.streamingTranslationEnabled !== false,
    glossaryAutoUpdate: merged.glossaryAutoUpdate !== false,
    glossaryPackMirrorUrl: typeof merged.glossaryPackMirrorUrl === 'string' ? merged.glossaryPackMirrorUrl.trim() : '',
    rubyTermMode,
  };
}

function applyThemeToDom(theme: Theme) {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = theme;
  }
}

function applyKeepFigureColorToDom(keepFigureColor: boolean) {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.keepFigureColor = keepFigureColor ? 'true' : 'false';
  }
}

function loadSyncTheme(): Theme {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem('refpin.theme.v1');
    if (saved === 'dark' || saved === 'sepia') return saved;
  } catch {
    // Ignore storage error
  }
  return 'light';
}

function loadSyncWindowChromeStyle(): WindowChromeStyle {
  if (typeof window === 'undefined') return 'windows';
  try {
    const saved = window.localStorage.getItem('refpin.chrome.v1');
    if (saved === 'mac') return 'mac';
  } catch {
    // Ignore storage error
  }
  return 'windows';
}

const initialTheme = loadSyncTheme();
const initialWindowChromeStyle = loadSyncWindowChromeStyle();
applyThemeToDom(initialTheme);
applyKeepFigureColorToDom(true);
if (desktopAdapter.isDesktop()) {
  void desktopAdapter.setWindowChromeTheme(initialTheme).catch(() => {});
}

function persistPreferences(state: PreferencesState) {
  const payload = {
    theme: state.theme,
    windowChromeStyle: state.windowChromeStyle,
    keepFigureColor: state.keepFigureColor,
    autoSyncEnabled: state.autoSyncEnabled,
    readingRulerEnabled: state.readingRulerEnabled,
    scholarLookupEnabled: state.scholarLookupEnabled,
    translateProfile: { ...state.translateProfile, apiKey: '' },
    layoutParserConfig: { ...state.layoutParserConfig, externalApiKey: '' },
    academicSearchConfig: { ...state.academicSearchConfig, semanticScholarApiKey: '' },
    cloudSyncConfig: { ...state.cloudSyncConfig, webdavPassword: '' },
  };
  try {
    window.localStorage?.setItem('refpin.theme.v1', state.theme);
    window.localStorage?.setItem('refpin.chrome.v1', state.windowChromeStyle);
  } catch {
    // Ignore
  }
  void desktopAdapter.setKv(PREFS_KV_KEY, payload).catch(() => {});
}

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  schedulerConfig: null,
  theme: initialTheme,
  windowChromeStyle: initialWindowChromeStyle,
  keepFigureColor: true,
  autoSyncEnabled: true,
  readingRulerEnabled: false,
  scholarLookupEnabled: false,
  translateProfile: DEFAULT_TRANSLATE_PROFILE,
  layoutParserConfig: DEFAULT_LAYOUT_PARSER_CONFIG,
  academicSearchConfig: DEFAULT_ACADEMIC_SEARCH_CONFIG,
  cloudSyncConfig: DEFAULT_CLOUD_SYNC_CONFIG,
  credentialStatus: DEFAULT_CREDENTIAL_STATUS,
  translateViewMode: 'off',
  hydrated: false,

  refreshCredentialStatus: async () => {
    if (!desktopAdapter.isDesktop()) {
      set({ credentialStatus: DEFAULT_CREDENTIAL_STATUS });
      return DEFAULT_CREDENTIAL_STATUS;
    }
    try {
      const status = await desktopAdapter.getCredentialStatus();
      set({ credentialStatus: status });
      return status;
    } catch {
      return get().credentialStatus;
    }
  },

  hydrate: async () => {
    const [saved, credStatus, parserStatus, schedulerConfig] = await Promise.all([
      desktopAdapter.getKv<{
        theme?: Theme;
        windowChromeStyle?: WindowChromeStyle;
        keepFigureColor?: boolean;
        autoSyncEnabled?: boolean;
        readingRulerEnabled?: boolean;
        scholarLookupEnabled?: boolean;
        translateProfile?: Partial<TranslateProfile>;
        layoutParserConfig?: Partial<LayoutParserConfig>;
        academicSearchConfig?: Partial<AcademicSearchConfig>;
        cloudSyncConfig?: Partial<CloudSyncConfig>;
      }>(PREFS_KV_KEY),
      desktopAdapter.isDesktop()
        ? desktopAdapter.getCredentialStatus().catch(() => DEFAULT_CREDENTIAL_STATUS)
        : Promise.resolve(DEFAULT_CREDENTIAL_STATUS),
      desktopAdapter.isDesktop()
        ? desktopAdapter.getLayoutParserStatus().catch(() => null)
        : Promise.resolve(null),
      desktopAdapter.isDesktop() ? desktopAdapter.schedulerConfig().catch(() => null) : Promise.resolve(null),
    ]);
    set({ schedulerConfig });
    if (!saved) {
      void desktopAdapter.setWindowChromeTheme(get().theme).catch(() => {});
      set((state) => ({
        credentialStatus: credStatus,
        layoutParserConfig: parserStatus
          ? { ...state.layoutParserConfig, onnxModelReady: parserStatus.onnxModelReady, modelSha256: parserStatus.modelSha256 ?? undefined }
          : state.layoutParserConfig,
        hydrated: true,
      }));
      return;
    }
    const theme: Theme = saved.theme === 'dark' || saved.theme === 'sepia' ? saved.theme : 'light';
    const keepFigureColor = saved.keepFigureColor ?? true;
    applyThemeToDom(theme);
    void desktopAdapter.setWindowChromeTheme(theme).catch(() => {});
    applyKeepFigureColorToDom(keepFigureColor);
    const translateProfile = normalizeTranslateProfile({
      ...saved.translateProfile,
      rubyTermMode: saved.translateProfile?.rubyTermMode ?? 'smart',
    });
    const layoutParserConfig = normalizeLayoutParserConfig({
      ...saved.layoutParserConfig,
      ...(parserStatus ? { onnxModelReady: parserStatus.onnxModelReady, modelSha256: parserStatus.modelSha256 ?? undefined } : {}),
    });
    const academicSearchConfig = normalizeAcademicSearchConfig(saved.academicSearchConfig);
    const cloudSyncConfig = normalizeCloudSyncConfig(saved.cloudSyncConfig);
    set({
      theme,
      windowChromeStyle: saved.windowChromeStyle === 'mac' ? 'mac' : 'windows',
      keepFigureColor,
      autoSyncEnabled: saved.autoSyncEnabled ?? true,
      readingRulerEnabled: saved.readingRulerEnabled ?? false,
      scholarLookupEnabled: saved.scholarLookupEnabled ?? false,
      translateProfile,
      layoutParserConfig,
      academicSearchConfig,
      cloudSyncConfig,
      credentialStatus: credStatus,
      hydrated: true,
    });
    const hasLegacyWebSecret = !desktopAdapter.isDesktop() &&
      Boolean(translateProfile.apiKey || layoutParserConfig.externalApiKey ||
        academicSearchConfig.semanticScholarApiKey || cloudSyncConfig.webdavPassword);
    if (hasLegacyWebSecret || !isValidRubyTermMode(saved.translateProfile?.rubyTermMode)) {
      persistPreferences(get());
    }
  },

  setTheme: (theme) => {
    applyThemeToDom(theme);
    void desktopAdapter.setWindowChromeTheme(theme).catch(() => {});
    set({ theme });
    persistPreferences(get());
  },

  setWindowChromeStyle: (windowChromeStyle) => {
    set({ windowChromeStyle });
    persistPreferences(get());
  },

  setKeepFigureColor: (keepFigureColor) => {
    applyKeepFigureColorToDom(keepFigureColor);
    set({ keepFigureColor });
    persistPreferences(get());
  },

  setAutoSyncEnabled: (autoSyncEnabled) => {
    set({ autoSyncEnabled });
    persistPreferences(get());
  },

  setReadingRulerEnabled: (readingRulerEnabled) => {
    set({ readingRulerEnabled });
    persistPreferences(get());
  },

  setScholarLookupEnabled: (scholarLookupEnabled) => {
    set({ scholarLookupEnabled });
    persistPreferences(get());
  },

  setTranslateProfile: (translateProfile) => {
    set((state) => ({
      translateProfile: normalizeTranslateProfile({
        ...translateProfile,
        rubyTermMode:
          translateProfile.rubyTermMode ?? state.translateProfile.rubyTermMode ?? 'smart',
      }),
    }));
    persistPreferences(get());
  },

  setLayoutParserConfig: (partial) => {
    set((state) => ({
      layoutParserConfig: normalizeLayoutParserConfig({
        ...state.layoutParserConfig,
        ...partial,
      }),
    }));
    persistPreferences(get());
  },

  setAcademicSearchConfig: (partial) => {
    set((state) => ({
      academicSearchConfig: normalizeAcademicSearchConfig({
        ...state.academicSearchConfig,
        ...partial,
      }),
    }));
    persistPreferences(get());
  },

  setCloudSyncConfig: (partial) => {
    set((state) => ({
      cloudSyncConfig: normalizeCloudSyncConfig({
        ...state.cloudSyncConfig,
        ...partial,
      }),
    }));
    persistPreferences(get());
  },

  setRubyTermMode: (mode) => {
    const rubyTermMode: RubyTermMode = isValidRubyTermMode(mode) ? mode : 'smart';
    set((state) => ({
      translateProfile: {
        ...state.translateProfile,
        rubyTermMode,
      },
    }));
    persistPreferences(get());
  },

  setTranslateViewMode: (translateViewMode) => set({ translateViewMode }),
}));
