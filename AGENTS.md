# RefPin Desktop — Engineering Guidelines

## Target Runtime & Browser Support Policy
- **Primary Runtime:** Windows 10/11 Desktop via **Tauri v2 + Edge WebView2 (Chromium 130+)**.
- **Web Dev Preview:** Modern Evergreen Chromium / Firefox / Safari.
- **Platform Policy:** Prefer native Web Platform primitives (`<dialog>` + `showModal()`, standard `scrollbar-color` / `scrollbar-width` with `@supports not` fallback, Popover API). Avoid adding heavy third-party UI component frameworks.

## Architectural Rules
1. **State Separation:** Never subscribe to high-frequency scroll/resize values in `src/App.tsx`. Drag resizing mutates DOM styles directly and commits to Zustand / storage only on `pointerup`.
2. **Multi-Tab Isolation:** All document handles, parse artifacts, pins, highlights, and jump history live per-tab in `src/state/tabsStore.ts`. Never introduce a global singleton `pdfDoc`.
3. **Persistent First-Class Translation:** All LLM translations go through `src/services/desktopTranslator.ts` (using Rust `http_post_json` when in Tauri) and persist per-block hashes to SQLite via `desktopAdapter`.
4. **i18n Reactivity:** React components must call `useI18n()` instead of importing static `t` directly from `src/i18n/core.ts` (static `t` is reserved for non-React services/stores).
5. **Security:** Never render untrusted HTML with `dangerouslySetInnerHTML`. Keep all API keys strictly in local SQLite/storage and never log credentials.
