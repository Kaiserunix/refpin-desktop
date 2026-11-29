import { create } from 'zustand';
import {
  DEFAULT_TRANSLATE_PROFILE,
  type RubyTermMode,
  type Theme,
  type TranslateProfile,
  type TranslateProviderKind,
  type TranslateViewMode,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';

interface PreferencesState {
  theme: Theme;
  keepFigureColor: boolean;
  autoSyncEnabled: boolean;
  readingRulerEnabled: boolean;
  scholarLookupEnabled: boolean;
  translateProfile: TranslateProfile;
  translateViewMode: TranslateViewMode;
  hydrated: boolean;

  hydrate: () => Promise<void>;
  setTheme: (theme: Theme) => void;
  setKeepFigureColor: (on: boolean) => void;
  setAutoSyncEnabled: (enabled: boolean) => void;
  setReadingRulerEnabled: (enabled: boolean) => void;
  setScholarLookupEnabled: (enabled: boolean) => void;
  setTranslateProfile: (profile: TranslateProfile) => void;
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

const initialTheme = loadSyncTheme();
applyThemeToDom(initialTheme);
applyKeepFigureColorToDom(true);

function persistPreferences(state: PreferencesState) {
  const payload = {
    theme: state.theme,
    keepFigureColor: state.keepFigureColor,
    autoSyncEnabled: state.autoSyncEnabled,
    readingRulerEnabled: state.readingRulerEnabled,
    scholarLookupEnabled: state.scholarLookupEnabled,
    translateProfile: state.translateProfile,
  };
  try {
    window.localStorage?.setItem('refpin.theme.v1', state.theme);
  } catch {
    // Ignore
  }
  void desktopAdapter.setKv(PREFS_KV_KEY, payload).catch(() => {});
}

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  theme: initialTheme,
  keepFigureColor: true,
  autoSyncEnabled: true,
  readingRulerEnabled: false,
  scholarLookupEnabled: false,
  translateProfile: DEFAULT_TRANSLATE_PROFILE,
  translateViewMode: 'off',
  hydrated: false,

  hydrate: async () => {
    const saved = await desktopAdapter.getKv<{
      theme?: Theme;
      keepFigureColor?: boolean;
      autoSyncEnabled?: boolean;
      readingRulerEnabled?: boolean;
      scholarLookupEnabled?: boolean;
      translateProfile?: Partial<TranslateProfile>;
    }>(PREFS_KV_KEY);
    if (!saved) {
      set({ hydrated: true });
      return;
    }
    const theme: Theme = saved.theme === 'dark' || saved.theme === 'sepia' ? saved.theme : 'light';
    const keepFigureColor = saved.keepFigureColor ?? true;
    applyThemeToDom(theme);
    applyKeepFigureColorToDom(keepFigureColor);
    const translateProfile = normalizeTranslateProfile({
      ...saved.translateProfile,
      rubyTermMode: saved.translateProfile?.rubyTermMode ?? 'smart',
    });
    set({
      theme,
      keepFigureColor,
      autoSyncEnabled: saved.autoSyncEnabled ?? true,
      readingRulerEnabled: saved.readingRulerEnabled ?? false,
      scholarLookupEnabled: saved.scholarLookupEnabled ?? false,
      translateProfile,
      hydrated: true,
    });
    if (!isValidRubyTermMode(saved.translateProfile?.rubyTermMode)) {
      persistPreferences(get());
    }
  },

  setTheme: (theme) => {
    applyThemeToDom(theme);
    set({ theme });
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
