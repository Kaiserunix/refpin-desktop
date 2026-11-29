# `refpin-backend` 实现契约与安全规范

> 本文档为独立 Rust crate `backend/`（`refpin-backend`）的唯一权威实现契约，经 Hydrogen 审校固化。所有符号、字段与边界约束均对应仓库现行代码，外包/外部实现方必须严格遵守。

---

## 1. 权限边界与目录隔离（Hard Boundary）

- **唯一可写目录**：外部实现方（如 Codex）**仅限**编辑 `backend/` 内源码与单元测试。
- **薄胶水例外**：仅当明确指派集成任务时，方可在 `src-tauri/src/` 中新增薄 IPC 转发函数并在 `src-tauri/src/lib.rs` 注册 `invoke_handler`，禁止在 `src-tauri/` 堆积业务逻辑。
- **绝对禁区**：
  - **严禁**修改 `src/` 下任何前端文件、UI 组件或 `src/domain/desktop.ts`。
  - **严禁**修改 `src-tauri/tauri.conf.json` 的窗口配置、权限与 CSP（`default-src 'self'; ... connect-src 'self' http://localhost:* http://127.0.0.1:* https:*`）。
  - **严禁**引入 Python 运行时、嵌入式解释器或外部 Python 子进程。

## 2. Hydrogen 净化门禁（Zero Direct Contractor Docs）

- **禁止直接提交文档**：外部实现方**严禁**向仓库提交任何新增 `.md` 文件、设计备忘录（design memos）、架构说明或大段散文式注释。
- **允许交付物**：仅限可编译 Rust 代码、trait 实现与 `#[cfg(test)]` 单元测试（行内仅保留简短的 `why` 注释）。任何契约或文档更新必须经 Hydrogen（`gemini-4-hydrogen`）审校改写后方可合入。

## 3. 线协议与 DTO 不可变契约

保持 `backend/src/schema.rs` 与 `src/domain/desktop.ts` 的 JSON 序列化 100% 兼容，**严禁私自改名、增删现有 `pub` 字段或更改 `#[serde(rename_all)]`**：

- **枚举（`snake_case`）**：
  - `LayoutEngineKind`: `Builtin` / `LocalOnnx` / `ExternalApi`
  - `ExternalParserPreset`: `Mineru` / `Babeldoc` / `Docling` / `Custom`
  - `CloudSyncMode`: `Off` / `Folder` / `Webdav`
  - `VisualZoneKind`: `Figure` / `Chart` / `Table` / `Equation` / `Algorithm` / `Heading` / `Body` / `Caption` / `Footnote`
- **DTO（`camelCase`）**：
  - `LayoutParserConfigDto` / `CloudSyncConfigDto` / `NormalizedRectDto` / `ParsedLayoutZoneDto` / `ParsedPageLayoutDto` / `PaperTermRecordDto` / `FullTextSearchHitDto` / `SyncReportDto` / `PdfCacheStatsDto`
- **凭证剔除红线**：前端 `LayoutParserConfig.externalApiKey` 与 `CloudSyncConfig.webdavPassword` **刻意不存在**于对应 Rust DTO 中。严禁向 DTO 回填明文密码或 Token 字段（须保持 `sync_config_never_serializes_secret_password_field` 单测通过）。
- **统一错误类型（`backend/src/lib.rs`）**：`BackendResult<T> = Result<T, BackendError>`；正式实现须替换全部 `NotImplemented` 占位，按语义返回 `InvalidInput` / `Io` / `Network` / `Conflict` / `Security`，严禁在错误文本中回显密钥或完整凭证。

---

## 4. 分模块实现契约

### 4.1 `storage`（`backend/src/storage/mod.rs`）

- **既有 SQLite 基线（`src-tauri/src/db.rs`）**：`PRAGMA journal_mode = WAL`、`PRAGMA foreign_keys = ON`、`PRAGMA user_version = 2`；既有表为 `papers`、`pins`、`highlights`、`translations`、`explanations`、`paper_terms(paper_hash, term, translation)`、`kv`。所有迁移必须幂等且向后兼容既有数据。
- **`PaperTermsStore: Send + Sync`**：
  - `list_paper_terms(&self, paper_hash: &str) -> BackendResult<Vec<PaperTermRecordDto>>`
  - `upsert_paper_term(&self, record: &PaperTermRecordDto) -> BackendResult<()>`
  - `delete_paper_term(&self, paper_hash: &str, term: &str) -> BackendResult<()>`
  - 须对既有 `paper_terms` 表做幂等列迁移，补齐 `locked INTEGER NOT NULL DEFAULT 0` 与 `updated_at INTEGER NOT NULL DEFAULT 0`（并推进 `user_version`），保持主键 `(paper_hash, term)`。
- **`FullTextSearchStore: Send + Sync`**：
  - `reindex_paper(&self, paper_hash: &str) -> BackendResult<()>`
  - `search_library(&self, query: &str, limit: usize) -> BackendResult<Vec<FullTextSearchHitDto>>`
  - 使用 SQLite **FTS5** 跨 `papers.file_name`、`translations.translated_text`、`highlights.payload_json`（text/note）、`pins.payload_json`（title/subtitle/textPreview）与 `paper_terms`（term/translation）建索引；正确处理 CJK 与英文查询及 FTS 特殊字符转义（恶意/非法语法不得 panic，应规范化或返回 `BackendError::InvalidInput`），返回准确 `source_kind`、`page_number` 与 `snippet`。

### 4.2 `credentials`（`backend/src/credentials/mod.rs`）

- **`CredentialSlot`**（`#[serde(rename_all = "snake_case")]`）：
  - `LlmApiKey`（`"llm_api_key"`）、`ExternalParserToken`（`"external_parser_token"`）、`WebdavPassword`（`"webdav_password"`）、`SyncE2ePassphrase`（`"sync_e2e_passphrase"`）。
- **`CredentialVault: Send + Sync`**：`get_secret` / `set_secret` / `delete_secret`。
  - 生产实现接入 **Windows Credential Manager / OS Keyring**（统一 service 标识如 `top.refpin.desktop` 与 `slot.account_name()`）；单测使用隔离内存实现，不得污染宿主系统凭证库。
  - **零明文泄露**：绝不将上述 4 个槽位的密钥写入 SQLite（含 `kv`）、同步快照、备份导出、日志文件或错误消息；写入空/纯空白密钥应拒绝（`InvalidInput`）或等价删除。

### 4.3 `sync`（`backend/src/sync/mod.rs`）

- **`SyncEngine: Send + Sync`**：
  - `export_atomic_snapshot(&self, db_path: &Path, out_path: &Path) -> BackendResult<()>`
  - `sync_now(&self, db_path: &Path, config: &CloudSyncConfigDto) -> BackendResult<SyncReportDto>`
  - `probe_remote(&self, config: &CloudSyncConfigDto) -> BackendResult<()>`
- **强制原子快照与禁传规则**：
  - `export_atomic_snapshot` **必须**通过 SQLite `VACUUM INTO ?1` 生成自洽单文件快照（若 `out_path` 已存在须先安全替换或写临时文件后原子重命名）；**严禁**直接拷贝、读取或同步在线 `-wal` / `-shm` 文件。
  - 快照与同步载荷**严禁**携带任何明文凭证（如 `kv` `preferences.v1` 中遗留的 `apiKey` / `externalApiKey` / `webdavPassword` 必须剥离，合并时保留本地已存凭证）。
- **合并与冲突策略**：
  - 支持 `CloudSyncMode::Folder`（本地同步盘目录）与 `CloudSyncMode::Webdav`。尊重 `sync_notes`（`pins`/`highlights`）、`sync_translations`（`translations`/`paper_terms`）、`sync_pdf_cache` 开关（`Folder` 模式下双向同步常规非符号链接 `.pdf` 且校验 `%PDF-` 头与 128 MiB 上限并执行本地 LRU 上限）。
  - 元数据/翻译/术语采用**字段级 LWW**（按 `updated_at` / `last_opened_at` 决胜，锁定术语不降级，保留本地已有 `papers.file_path`）；`pins` 与 `highlights` 采用按 `(paper_hash, id)` 的**集合并集（set-union）+ 时间戳消解**，并在 `SyncReportDto` 如实汇报 `papers_merged` / `terms_merged` / `translations_merged` / `conflicts_resolved`；合并在单事务内完成并重算受影响论文的 `library_fts` 索引。
- **WebDAV 并发安全与 E2E 加密**：
  - WebDAV 读写必须使用 `ETag` 与 `If-Match`（首次创建用 `If-None-Match: *`）实现乐观并发控制；远端 ETag 失配（HTTP `412`）必须返回 `BackendError::Conflict`，`401`/`403` 返回 `BackendError::Security`，禁止盲目覆盖。
  - WebDAV 端点仅允许 `http` / `https`，禁止自动与手动重定向（`Policy::none()`，任何 `3xx` 响应直接返回 `BackendError::Security`，防止跳转泄露 Basic/Bearer 凭证）；通过 `resolve_to_addrs` 固定 DNS 与校验 `remote_addr()`，屏蔽云元数据与链路本地地址（`169.254.169.254`、`fe80::/10`、`metadata.google.internal` 等），同时允许显式配置的局域网/自托管 NAS 端点。
  - 当 `config.encrypt_e2e == true` 时，从 `CredentialSlot::SyncE2ePassphrase` 取口令经强 KDF（PBKDF2-HMAC-SHA256，校验迭代次数在 `100_000..=2_000_000` 之间 + 随机 16B 盐）派生 256 位密钥，采用 **AES-256-GCM**（每包独立 96-bit 随机 nonce）加密远端载荷；明文临时库仅可置于隔离系统临时目录（严禁落盘于同步盘目录），缺失口令、未开 E2E 却遇加密魔数或 GCM 校验失败返回 `BackendError::Security`。

### 4.4 `cache`（`backend/src/cache/mod.rs`）

- 常量 `DEFAULT_MAX_PDF_CACHE_BYTES: u64 = 512 * 1024 * 1024`（512 MiB）。
- **`PdfCacheManager: Send + Sync`**：
  - `stats(&self, cache_dir: &Path, max_bytes: u64) -> BackendResult<PdfCacheStatsDto>`
  - `enforce_lru_limit(&self, cache_dir: &Path, max_bytes: u64) -> BackendResult<u64>`
  - `clear_all(&self, cache_dir: &Path) -> BackendResult<u64>`
- **实现规则**：仅统计/清理 `cache_dir` 内常规 `.pdf` 缓存文件（拒绝符号链接逃逸，清理遗留 `.tmp.*`）；`enforce_lru_limit` 按访问时间（回退修改时间）由旧到新淘汰直至 `total_bytes <= max_bytes` 并返回释放字节数；`cache_dir` 不存在时安全返回 `0`。

### 4.5 `parser`（`backend/src/parser/mod.rs`, `onnx_doclayout.rs`, `external_api.rs`）

- 统一实现 `LayoutParserBackend: Send + Sync`（`kind` / `version` / `is_ready` / `parse_page(&PageParseRequest)`），坐标严格输出 `[0.0, 1.0]` `NormalizedRectDto`。
- **`OnnxDocLayoutParser`（纯 Rust `ort`，零 Python）**：
  - 通过可选特性 `onnx-runtime`（`ort` `load-dynamic`，按 `ORT_DYLIB_PATH` / 可执行目录 / 模型目录探测 `onnxruntime.dll` 并在缺失时安全报错而非 panic）加载本地 DocLayout ONNX 模型，在 Rust 内完成图像解码（含解压炸弹尺寸上限）、letterbox 预处理、张量推理、置信度过滤与 NMS 后处理，映射至 `VisualZoneKind`，`engine` 返回 `LayoutEngineKind::LocalOnnx`。未启用 `onnx-runtime`、模型不存在或空/损坏时 `is_ready() == false` 且 `parse_page` 返回明确错误。
- **`ExternalLayoutApiParser`（MinerU / BabelDOC / Docling / Custom）**：
  - 按 `ExternalParserPreset` 构造请求并从 `CredentialSlot::ExternalParserToken` 注入认证头；`engine` 返回 `LayoutEngineKind::ExternalApi`。
  - **SSRF 防护（对齐 `src-tauri/src/http.rs`）**：仅允许 `http` / `https`（`validate_http_url`）；使用无自动重定向客户端（`reqwest::redirect::Policy::none()`，POST+Bearer 请求遇到任何 `3xx` 重定向直接返回 `BackendError::Security`，严禁跳转或转发 `ExternalParserToken`）；响应体受超时与 `MAX_JSON_RESPONSE_BYTES`（32 MiB）限制；复用 `is_blocked_ip` / `is_blocked_hostname`、DNS 固定（`resolve_to_addrs`）与对端 `remote_addr()` 校验，封锁云元数据（`169.254.169.254`）、链路本地、CGNAT、保留/基准/文档网段、内网私网（`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`fc00::/7`、`fe80::/10`）及 `.local`/`.internal`；仅当用户显式配置本机解析服务（如默认 `http://127.0.0.1:8000`）时允许直连回环地址（`127.0.0.1` / `::1` / `localhost`），严禁非回环域名解析到回环地址。

---

## 5. 验收门禁（Acceptance Gates）

每次提交前必须全部通过以下检查，且**零编译器警告**：
1. `cargo test --manifest-path backend/Cargo.toml --offline` 与 `cargo test --manifest-path backend/Cargo.toml --offline --features onnx-runtime` 全绿，且无任何编译器/Cargo 警告。
2. `cargo test --manifest-path src-tauri/Cargo.toml --lib` 全绿，零告警。
3. 未修改任何 `src/` 文件且无前端回归（若触及 `src-tauri/` 薄 IPC，须同步验证 `pnpm exec tsc --noEmit` 与 `pnpm test`）。
4. 确认未新增或擅自修改任何 `.md` / 设计说明文件（`backend/CONTRACT.md` 仅可由 Hydrogen 变更）。
