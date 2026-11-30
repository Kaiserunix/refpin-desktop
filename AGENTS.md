# RefPin Desktop — Engineering Guidelines

## Target Runtime & Browser Support Policy
- **Primary Runtime:** Windows 10/11 Desktop via **Tauri v2 + Edge WebView2 (Chromium 130+)**.
- **Web Dev Preview:** Modern Evergreen Chromium / Firefox / Safari.
- **Platform Policy:** Prefer native Web Platform primitives (`<dialog>` + `showModal()`, standard `scrollbar-color` / `scrollbar-width` with `@supports not` fallback, Popover API). Avoid adding heavy third-party UI component frameworks.

## Versioning & Release Policy
- **`0.x.0` — Stable Release (稳定版本):** Production-ready milestone with full verification gates passing, zero known P0 defects, and verified upgrade compatibility from prior releases. Published as a stable GitHub Release (`prerelease: false`).
- **`0.x.y` (`y > 0`) — Feature Preview Release (尝鲜版):** Incremental preview builds shipping new features or experimental capabilities on top of `0.x.0` (e.g., `0.2.1`, `0.2.2`). Published as a GitHub Pre-release (`prerelease: true`), and graduated to `0.(x+1).0` once hardened.
- **Version Lockstep:** `package.json`, `backend/Cargo.toml`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` must always share the exact same version string, enforced unconditionally on `v*.*.*` release tags.
- **Installer Budget:** Windows NSIS and MSI installers must stay strictly under **10 MiB**; ONNX layout models and runtimes are never bundled into installers and are fetched on demand with SHA-256 verification.

## Architectural & Security Rules
1. **State Separation & Save Integrity:** Never subscribe to high-frequency scroll/resize values in `src/App.tsx`. Drag resizing mutates DOM styles directly and commits to Zustand / storage only on `pointerup`. Never drop dirty edits or advance persisted baselines before SQLite confirms the write.
2. **Multi-Tab Isolation & Lifecycle:** All document handles, parse artifacts, pins, highlights, jump history, and abortable job generations live per-tab in `src/state/tabsStore.ts`. Never introduce a global singleton `pdfDoc`. Closing one or multiple tabs must share the same cancellation path while preserving shared backend jobs for other open tabs of the same paper.
3. **SQLite Single Source of Truth:** All SQLite schema DDL, `PRAGMA user_version` migrations, and storage queries live exclusively in `backend/src/storage/` (`src-tauri/src/db.rs` remains a thin facade). Refuse writes when opening a database with a newer unknown `user_version`.
4. **First-Class Translation & Rust LLM Scheduling:** Desktop LLM translations, deep explanations, and library RAG synthesis route through the Rust LLM scheduler (`backend/src/llm/`) and persist per-block translations to SQLite via `desktopAdapter`.
5. **Sync Privacy & E2E Invariants:** Outbound sync snapshots must include only allowlisted business entities matching enabled sync scopes—never raw `paper_pages`, `paper_chunks`, `paper_chunk_embeddings`, `llm_usage_ledger`, or machine-local paths. When E2E encryption is enabled, zero plaintext user data or cached PDFs may be written to sync targets.
6. **i18n Reactivity:** React components must call `useI18n()` instead of importing static `t` directly from `src/i18n/core.ts` (static `t` is reserved for non-React services/stores). Keep `src/i18n/locales/en.ts` and `zh.ts` in strict key parity.
7. **Security & Credential Boundaries:** Never render untrusted HTML with `dangerouslySetInnerHTML`. Store all API keys, sync credentials, and proxy passwords strictly in OS Keyring (`backend/src/credentials/`), bind credential attachment in Rust to saved service origins, scrub exported/synced preferences via allowlists, and never log secrets.
8. **Repository & Documentation Hygiene:** Do not commit temporary audit reports, scratch notes, or phase-numbered dump files into the repository. Historical analysis reports live outside the repo and should not be read automatically unless explicitly requested.
