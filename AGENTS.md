# RefPin Desktop — Engineering & Multi-Agent Workflow Guidelines

## 1. Target Runtime & Browser Support Policy
- **Primary Runtime:** Windows 10/11 Desktop via **Tauri v2 + Edge WebView2 (Chromium 130+)**.
- **Web Dev Preview:** Modern Evergreen Chromium / Firefox / Safari.
- **Platform Policy:** Prefer native Web Platform primitives (`<dialog>` + `showModal()`, standard `scrollbar-color` / `scrollbar-width` with `@supports not` fallback, Popover API). Avoid adding heavy third-party UI component frameworks.

## 2. Versioning & Release Policy
- **`0.x.0` — Stable Release (稳定版本):** Production-ready milestone with full verification gates passing, zero known P0 defects, real-device upgrade/smoke verification, and verified compatibility from prior releases. Published as a stable GitHub Release (`prerelease: false`).
- **`0.x.y` (`y > 0`) — Feature Preview Release (尝鲜版):** Incremental preview builds shipping new features or experimental capabilities on top of `0.x.0` (e.g., `0.2.1`, `0.2.2`). Published as a GitHub Pre-release (`prerelease: true`), and graduated to `0.(x+1).0` once hardened.
- **Version Lockstep:** `package.json`, `backend/Cargo.toml`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` must always share the exact same version string, enforced unconditionally on `v*.*.*` release tags.
- **Installer Budget:** Windows NSIS and MSI installers must stay strictly under **10 MiB**; ONNX layout models and runtimes are never bundled into installers and are fetched on demand with SHA-256 verification.

## 3. Architectural & Security Rules
1. **State Separation & Save Integrity:** Never subscribe to high-frequency scroll/resize values in `src/App.tsx`. Drag resizing mutates DOM styles directly and commits to Zustand / storage only on `pointerup`. Never drop dirty edits or advance persisted baselines before SQLite confirms the write.
2. **Multi-Tab Isolation & Lifecycle:** All document handles, parse artifacts, pins, highlights, jump history, and abortable job generations live per-tab in `src/state/tabsStore.ts`. Never introduce a global singleton `pdfDoc`. Closing one or multiple tabs must share the same cancellation path while preserving shared backend jobs for other open tabs of the same paper.
3. **SQLite Single Source of Truth:** All SQLite schema DDL, `PRAGMA user_version` migrations, and storage queries live exclusively in `backend/src/storage/` (`src-tauri/src/db.rs` remains a thin facade). Refuse writes when opening a database with a newer unknown `user_version`.
4. **First-Class Translation & Rust LLM Scheduling:** Desktop LLM translations, deep explanations, and library RAG synthesis route through the Rust LLM scheduler (`backend/src/llm/`) and persist per-block translations to SQLite via `desktopAdapter`.
5. **Sync Privacy & E2E Invariants:** Outbound sync snapshots must include only allowlisted business entities matching enabled sync scopes—never raw `paper_pages`, `paper_chunks`, `paper_chunk_embeddings`, `llm_usage_ledger`, or machine-local paths. When E2E encryption is enabled, zero plaintext user data or cached PDFs may be written to sync targets.
6. **i18n Reactivity:** React components must call `useI18n()` instead of importing static `t` directly from `src/i18n/core.ts` (static `t` is reserved for non-React services/stores). Keep `src/i18n/locales/en.ts` and `zh.ts` in strict key parity.
7. **Security & Credential Boundaries:** Never render untrusted HTML with `dangerouslySetInnerHTML`. Store all API keys, sync credentials, and proxy passwords strictly in OS Keyring (`backend/src/credentials/`), bind credential attachment in Rust to saved service origins, scrub exported/synced preferences via allowlists, and never log secrets.
8. **Repository & Documentation Hygiene:** Do not commit temporary audit reports, scratch notes, or phase-numbered dump files into the repository. Historical analysis reports live outside the repo, are marked `[ARCHIVE / DO NOT AUTO-READ]`, and are read on demand only.

## 4. Multi-Agent Collaboration & Dual-Track Release Workflow

### 4.1 Roles & Hard Boundaries
| Role | Tool / Model | Responsibilities | Hard Redlines (Never Cross) |
| :--- | :--- | :--- | :--- |
| **Zero (Product Director & Aesthetic Owner)** | User | Sets direction, approves Kill/Keep/Converge scope, signs off on UI/UX feel and releases. | Never dragged into Rust/SQLite plumbing or raw low-level audit jargon. |
| **Gemini (`Neon / Carbon`)** | Antigravity Main Agent | Orchestrates Astra & Hydrogen; translates & distills Astra's reports into plain-language decisions; leads frontend architecture, UI/UX, interaction polish, and visual QA with Zero. | Never writes large backend subsystems in place of Astra; never adds unapproved UI/feature bloat. |
| **Astra (`gpt-6.2-astra`)** | Local Codex CLI (`codex exec`) | Writes backend Rust code & unit/contract tests (`high`, `--approve-for-me`); runs read-only architecture audits & roadmap outlook (`xhigh`, `-s read-only`); may maintain pure parsing/data engines (`src/engine/`) when explicitly assigned. | **Strict UI Fence:** NEVER modify `src/features/**`, `src/ui/**`, `src/App.tsx`, CSS stylesheets, landing/settings page structure, or draw buttons/panels. Limit frontend touches strictly to agreed pure contracts (`src/domain/`, `src/platform/desktopAdapter.ts`, or explicitly authorized pure `src/engine/` & store/service data fixes). |
| **Hydrogen (`gemini-4-hydrogen-high`)** | Antigravity Swarm Worker | Runs after every Astra coding cycle to strip stray `.md` files, verbose AI narration comments, phase-numbered filenames/labels, and dead code. | Never alters business logic or user-facing behavior. |

### 4.2 Five-Stage Dual-Track Cycle
1. **Stage 1 — Audit & Outlook (AI-Led, Read-Only):**
   - Run `codex exec -m gpt-6.2-astra -c 'model_reasoning_effort="xhigh"' -s read-only`.
   - Output 4 evidence-backed sections (with file paths/line refs): (a) Overall maturity assessment, (b) Backend evaluation & P0/P1/P2 risks, (c) Frontend engineering suggestions only (no scoring, no edits), (d) Next-milestone capability outlook *(full 5–8 item outlook runs only before a `0.x.0` major milestone; skipped on `0.x.y` previews to prevent scope creep)*.
2. **Stage 2 — Product Convergence (Gemini → Zero):**
   - Before presenting to Zero, Gemini distills Astra's report into a **1-minute plain-language brief** (never dumping raw line-number walls), applies **Kill / Automate (Hide) / Converge** subtraction against minimalist design principles, and surfaces **3–5 crisp decision questions**.
   - Archive the full technical report outside the repo with `[ARCHIVE / DO NOT AUTO-READ]` for optional drill-down only.
3. **Stage 3 — Backend AI-Loop (Autonomous):**
   - Gemini defines exact IPC contracts and acceptance gates → Astra (`high`, `--approve-for-me`) implements in modular phases → Gemini reviews diff, UI fence, and bundle size (rejects and retries on defects, commits clean phases) → Hydrogen cleans up stray docs/comments/phase names.
   - **Mandatory Exit Gates before Frontend Stage:** `cargo test` (default & `--features onnx-runtime`) + `cargo clippy --all-targets -- -D warnings` clean; Rust contract tests for every new IPC; Windows installers strictly `< 10 MiB`; zero unauthorized Astra edits under `src/features/**` or CSS.
4. **Stage 4 — Frontend Human-Loop (Zero + Gemini):**
   - Consumes stabilized `desktopAdapter` contracts only. Align on minimalist information architecture first ("invisible during reading, one click when needed"), implement React/CSS polish, perform real-screen/screenshot visual QA with Zero until satisfied, and verify `tsc --noEmit`, `pnpm test`, and `pnpm run eval:immersive`.
5. **Stage 5 — Pre-Release Red-Team Gate:**
   - Run a focused read-only Astra `xhigh` pass targeting **P0 privacy, data loss, concurrency, credential binding, and upgrade regressions only** (no new feature proposals).
   - For `0.x.0` stable releases, additionally verify real-device upgrade from prior release, real storage/sync/large-PDF cold boot, and `< 10 MiB` signed installers before tagging.

### 4.3 Model & Effort Quick Reference
| Task | Tool / Model | Sandbox & Effort |
| :--- | :--- | :--- |
| Backend coding, unit tests, P0 bugfixes | Codex CLI `gpt-6.2-astra` | `high` + `--approve-for-me` (backend & approved pure contracts only) |
| Deep audit, red-team gate, `0.x.0` outlook | Codex CLI `gpt-6.2-astra` | `xhigh` + `-s read-only` (strictly read-only) |
| Product convergence, plain-language briefs, frontend UI/UX | Antigravity (`Neon / Carbon`) | Main conversation + visual QA with Zero |
| Post-Astra doc, comment & naming cleanup | Swarm `gemini-4-hydrogen-high` | After every Astra coding round |
