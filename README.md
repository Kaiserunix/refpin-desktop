# RefPin Desktop · 浮页（Windows v0.2.0）

版本约定：`0.x.0` 为稳定版，`0.x.y`（`y > 0`）为功能尝鲜版。

面向 Windows 的**极简光学双语学术阅读与无限画布工作台**，基于开源项目 [xxxpixel-x/RefPin](https://github.com/xxxpixel-x/RefPin)（MIT 许可证）以 **Tauri v2 + Rust + SQLite + WebView2** 深度重构为原生桌面端（Windows 安装包均小于 **10 MiB**，零 Electron 冗余）。

> A local-first, minimalist Windows desktop academic PDF reader and infinite pin canvas built on **Tauri v2 + Rust + SQLite**, ported and expanded from [xxxpixel-x/RefPin](https://github.com/xxxpixel-x/RefPin) (MIT).

---

## 视觉与核心特性预览 · Feature Showcase

### 1. Logo D 极简光学首页 & 五源全网学术检索（Spotlight）
无需离开桌面端即可并发聚合 **OpenAlex + Semantic Scholar + arXiv + Crossref + Unpaywall** 五大开放学术索引（零额外 Rust 依赖，Rust `std::thread::scope` 真并行）；支持关键词/精确 DOI 检索、被引数排序、一键拉取免费 OA PDF 直接打开，付费论文支持 HTTPS 机构 EZproxy 与 Google Scholar 一键外跳。

![RefPin Desktop Landing & Multi-Source Academic Search](docs/screenshots/01-landing-spotlight-scholar-light.png)

### 2. PDF 图表直拖无限画布 & 零弹窗 3 步隐形上手
平时 PDF 纸面零视觉噪音；鼠标悬停在论文中的 `Figure / Table / Eq.` 本体时，静默浮现裁切框与右上角「拖到画布」手柄——**单击即钉，按住向右拖在纯读模式下会自动滑开分屏并精准落位**。首次打开内置样张时在角落提供极轻的 3 步零弹窗微引导卡（完成自动打勾淡出，绝不打断阅读）。

![Direct PDF Figure Hover Handle & Zero-Modal Discovery](docs/screenshots/02-figure-hover-discovery-dark.png)

### 3. 双轨无限画布（Infinite Pin Canvas）
彻底消灭读论文时“第 7 页引用了第 3 页 Figure 1，被迫上下狂翻”的痛点：支持 **纯读 / 分屏 / 全画布** 三空间步进、随页浮现的随行卡片（Ghost Follow）、四角长驻停靠（Sticky）、自由连线标注逻辑推导、双击写便签、框选多图、大图灯箱、跨篇对比桌与 `Ctrl+Z` 撤销。

![Split Workspace & Infinite Pin Canvas](docs/screenshots/03-split-infinite-canvas-dark.png)

### 4. 四态沉浸翻译、术语注音与引文零打断速览
支持 **原文 / 翻译 / 精读 / 双语** 四种阅读态：翻译模式下原位覆盖排版并保留公式与图表真彩、行内术语自动注音（Ruby）、**按住 `Alt` 瞬间透视英文原文**，所有块级译文按段落哈希持久化于本地 SQLite（二次打开秒出、绝不重复计费）。点击正文金色下划线引用即时弹出速览卡，支持联网补全、复制 BibTeX、一键打开 OA PDF 或跳转 `Google Scholar ↗`。

![Sepia In-Place Translation, Ruby Glosses & Citation Peek Card](docs/screenshots/04-translate-overlay-peek-sepia.png)

### 5. 精读重排视图 & 术语详解面板
针对长文深读提供重构版式的 **精读（Reflow Reader）** 模式与可联动定位的 **术语详解面板（Term Inspector）**，支持浅色 / 暖纸 / 深色三套光学护眼主题与全量中英双语切换。

![Reflow Reader & Term Inspector](docs/screenshots/05-reflow-reader-terms-light.png)

### 6. 四标签极简设置 & 系统凭据库（OS Keyring）安全隔离
基于原生 `<dialog>` 实现的四标签设置面板（翻译与术语 / 版面解析 / 学术检索 / 云同步），支持 BYOK OpenAI-Compat、本地 Ollama、可选本地 ONNX 版面解析、WebDAV 同步与高校 EZproxy；所有 API Key 与密码严格存储于 Windows 系统凭据库（OS Keyring），绝不写入明文配置或日志。

![Native Dialog Settings — Academic Search Tab](docs/screenshots/06-settings-academic-search-dark.png)

---

## 核心能力速览

| 模块 | 核心特性 |
| :--- | :--- |
| **原生桌面宿主** | Tauri v2（Rust + Windows WebView2），安装包 < 10 MiB，单实例多标签页、`.pdf` 关联、零拷贝文件读取、无 CORS 代理 |
| **五源全网检索** | OpenAlex + Semantic Scholar + arXiv + Crossref + Unpaywall 并行聚合、DOI 精确解析、去重排序、15m/24h 缓存、EZproxy & Google Scholar 外跳 |
| **无限画布与钉图** | PDF 图/表/公式本体悬停直拖、纯读拖动自动滑开分屏、自由连线与分组、随行卡 + 固定角落停靠、任意区域截屏框选（`S`）、跨篇对比桌 |
| **沉浸翻译与术语** | 原文 / 翻译 / 精读 / 双语四态、按住 `Alt` 透视原文、SQLite 段落哈希缓存、Ruby 术语注音、术语面板与 AI 伴读解释 |
| **极简 UX 与安全** | 浅色 / 暖纸 / 深色三套护眼主题、9 组核心快捷键（进阶键收于原生 `<details>`）、OS Keyring 密钥存储、Markdown / 图文 ZIP 备份与 WebDAV 同步 |

---

## 快速开始 · Quick Start

环境要求：Node.js 20+、pnpm、Rust 工具链、Windows WebView2（Win10/11 已内置）。

```powershell
pnpm install

# 1) 浏览器快速预览前端
pnpm dev

# 2) 启动完整 Tauri v2 桌面端（Rust 五源检索 + SQLite + OS Keyring）
pnpm tauri:dev

# 3) 运行全量类型检查、前端单测（462 用例）与 Rust 单测（118 用例）
npx tsc --noEmit
pnpm test
cargo test --manifest-path backend/Cargo.toml --offline
cargo test --manifest-path src-tauri/Cargo.toml --lib

# 4) 编译 Windows 正式安装包（NSIS .exe / MSI .msi）
pnpm tauri build
```

---

## 目录结构 · Project Layout

```text
desktop/
├── backend/                 # Rust 核心库：SQLite v2/FTS5、OS Keyring、五源学术聚合引擎、ONNX 版面解析、WebDAV 同步
├── src-tauri/               # Tauri v2 桌面宿主：IPC 命令、单实例多标签、无 CORS HTTP、安全外部链接白名单
├── src/
│   ├── domain/              # 桌面端领域类型与配置契约
│   ├── engine/              # PDF 解析、双通道引用识别、术语抽取、回链、自动裁图引擎
│   ├── platform/            # Tauri / Web 统一宿主适配层（desktopAdapter）
│   ├── state/               # 按更新频率拆分的 Zustand Stores（多标签严格隔离）
│   ├── services/            # 论文会话、SQLite 持久化翻译、学术检索辅助、笔记/ZIP 导出
│   ├── ui/                  # 原生 <dialog> ModalDialog、ToastViewport 等基础原语
│   └── features/            # reader / pinboard / peek / translation / terms / overlays / paper-index / tabs / annotations
├── eval/                    # 可复现引用识别与沉浸排版评测集
├── docs/screenshots/        # v0.1.0 特性展示截图
└── public/                  # PDF.js CMap、标准字体与中英内置试读样张
```

## License

MIT — 继承自 [xxxpixel-x/RefPin](https://github.com/xxxpixel-x/RefPin)。
