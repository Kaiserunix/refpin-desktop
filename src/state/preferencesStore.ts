import { create } from 'zustand';
import {
  DEFAULT_TRANSLATE_PROFILE,
  type Theme,
  type TranslateProfile,
  type TranslateViewMode,
} from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';

interface PreferencesState {
  theme: Theme;
  autoSyncEnabled: boolean;
  readingRulerEnabled: boolean;
  scholarLookupEnabled: boolean;
  translateProfile: TranslateProfile;
  translateViewMode: TranslateViewMode;
  hydrated: boolean;

  hydrate: () => Promise<void>;
  setTheme: (theme: Theme) => void;
  setAutoSyncEnabled: (enabled: boolean) => void;
  setReadingRulerEnabled: (enabled: boolean) => void;
  setScholarLookupEnabled: (enabled: boolean) => void;
  setTranslateProfile: (profile: TranslateProfile) => void;
  setTranslateViewMode: (mode: TranslateViewMode) => void;
}

const PREFS_KV_KEY = 'preferences.v1';

function applyThemeToDom(theme: Theme) {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = theme;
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

function persistPreferences(state: PreferencesState) {
  const payload = {
    theme: state.theme,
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
  autoSyncEnabled: true,
  readingRulerEnabled: false,
  scholarLookupEnabled: false,
  translateProfile: DEFAULT_TRANSLATE_PROFILE,
  translateViewMode: 'off',
  hydrated: false,

  hydrate: async () => {
    const saved = await desktopAdapter.getKv<{
      theme?: Theme;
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
    applyThemeToDom(theme);
    set({
      theme,
      autoSyncEnabled: saved.autoSyncEnabled ?? true,
      readingRulerEnabled: saved.readingRulerEnabled ?? false,
      scholarLookupEnabled: saved.scholarLookupEnabled ?? false,
      translateProfile: {
        ...DEFAULT_TRANSLATE_PROFILE,
        ...saved.translateProfile,
      },
      hydrated: true,
    });
  },

  setTheme: (theme) => {
    applyThemeToDom(theme);
    set({ theme });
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
    set({
      translateProfile: {
        ...translateProfile,
        apiBaseUrl: translateProfile.apiBaseUrl.trim(),
        apiKey: translateProfile.apiKey.trim(),
        model: translateProfile.model.trim(),
      },
    });
    persistPreferences(get());
  },

  setTranslateViewMode: (translateViewMode) => set({ translateViewMode }),
}));
