# RefPin Desktop · 浮页（Windows v0.2.2）

版本约定：`0.x.0` 为稳定版，`0.x.y`（`y > 0`）为功能尝鲜版。

面向 Windows 的**极简光学双语学术阅读与无限画布工作台**，最初衍生自开源项目 [xxxpixel-x/RefPin](https://github.com/xxxpixel-x/RefPin)（MIT 许可证），现独立演进并以 **Tauri v2 + Rust + SQLite + WebView2** 深度重构为原生桌面端（Windows 安装包均小于 **10 MiB**，零 Electron 冗余）。

> A local-first, minimalist Windows desktop academic PDF reader and infinite pin canvas built on **Tauri v2 + Rust + SQLite**. Originally derived from [xxxpixel-x/RefPin](https://github.com/xxxpixel-x/RefPin) under the MIT License and independently developed for native Windows desktop workflows.

---

## 视觉与核心特性预览 · Feature Showcase

### 1. Logo D 极简光学首页 & 五源全网学术检索（Spotlight）
无需离开桌面端即可并发聚合 **OpenAlex + Semantic Scholar + arXiv + Crossref + Unpaywall** 五大开放学术索引（零额外 Rust 依赖，Rust `std::thread::scope` 真并行）；支持关键词/精确 DOI 检索、被引数排序、一键拉取免费 OA PDF 直接打开，付费论文支持 HTTPS 机构 EZproxy 与 Google Scholar 一键外跳。

![RefPin Desktop Landing & Multi-Source Academic Search](docs/screenshots/01-landing-spotlight-scholar-light.png)

### 2. PDF 图表直拖无限画布 & 零弹窗 3 步隐形上手
平时 PDF 纸面零视觉噪音；鼠标悬停在论文中的 `Figure / Table / Eq.` 本体时，静默浮现裁切框与右上角「拖到画布」手柄——**单击即钉，按住向右拖在纯读模式下会自动滑开分屏并精准落位**。首次打开内置样张时在角落提供极轻的 3 步零弹窗微引导卡（完成自动打勾淡出，绝不打断阅读）。

![Direct PDF Figure Hover Handle & Zero-Modal Discovery](docs/screenshots/02-figure-hover-discovery-dark.png)

### 3. 双轨无限画布（Infinite Pin Canvas）
彻底消灭读论文时“第 7 页引用了第 3 页 Figure 1，被迫上下狂翻”的痛点：支持 **纯读 / 分屏 / 全画布** 三空间步进、随页浮现的随行卡片（Ghost Follow）、四角长驻停靠（Sticky）、自由连线标注逻辑推导、双击写便签、框选多图、大图灯箱、跨篇对比桌与 `Ctrl+Z` 撤销，全画布与灯箱交互配备定制 24×24 光学 SVG 光标。

![Split Workspace & Infinite Pin Canvas](docs/screenshots/03-split-infinite-canvas-dark.png)

### 4. 四态沉浸翻译、术语注音与引文零打断速览
支持 **原文 / 翻译 / 精读 / 双语** 四种阅读态：翻译模式下原位覆盖排版并保留公式与图表真彩、行内术语自动注音（Ruby）、**按住 `Alt` 瞬间透视英文原文**，所有块级译文按段落哈希持久化于本地 SQLite（二次打开秒出、绝不重复计费）。点击正文金色下划线引用即时弹出速览卡，支持联网补全、复制 BibTeX、一键打开 OA PDF 或跳转 `Google Scholar ↗`。

![Sepia In-Place Translation, Ruby Glosses & Citation Peek Card](docs/screenshots/04-translate-overlay-peek-sepia.png)

### 5. 精读重排视图 & 术语详解面板（浅色光学主题）
针对长文深读提供重构版式的 **精读（Reflow Reader）** 模式与可联动定位的 **术语详解面板（Term Inspector）**，支持浅色 / 暖纸 / 深色三套光学护眼主题与全量中英双语切换。

![Reflow Reader & Term Inspector](docs/screenshots/05-reflow-reader-terms-light.png)

### 6. 精读首页版面识别 & Windows 无边框尖角光学标题栏（v0.2.1）
`v0.2.1` 彻底重构论文首页 Front-Matter 识别与排版：主标题以真 `<h1>` 居中呈现且严禁 Ruby 注音干扰，8 位作者与单位自动排布为均衡多列作者网格（零误判 `Table / Eq.` 卡片），顶栏采用 Windows 原生无边框尖角（`DWMWCP_DONOTROUND`）与三主题 1px 细边框联动。

![Reflow Page 1 Front-Matter & Sharp Windows Frameless Chrome](docs/screenshots/06-reflow-frontmatter-windows-dark.png)

### 7. 双语伴读双向锚定跟随 & 可选 Mac 红绿灯标题栏（v0.2.2）
双语伴读升级为**块级双向实时锚定同步**，右侧默认收敛为清爽的「仅译文」流式呈现（消除左右两遍英文原文的视觉冗余，保持 1:1 段落对照节奏；单卡仍可随时按需点开「原文」核对），并修复英文跨行复合连字符拼接（如 `English-to-German`）；顶栏支持一键切换可选的 macOS 风格红绿灯控制区。

![Bilingual Bidirectional Sync & Optional Mac Traffic-Light Chrome](docs/screenshots/07-bilingual-sync-mac-dark.png)

### 8. 设置中心 UI 2.0：流式分节翻译 & 577 词七大领域标准术语库（v0.2.1）
原生 `<dialog>` 升级为左侧垂直导航（`aria-orientation="vertical"`），收敛为四大核心分组：支持按章节并发流式翻译与三档译后润色（关闭 / 快模型轻量润色 / 强模型深度统合），内置 **577 条 7 大学科标准术语种子词库**（断网开箱即用），单排紧凑领域胶囊 + 静默自动检查更新 + 一键「检查更新」且永不覆盖个人锁词。

![Settings Center UI 2.0 — Translation & 577-Term Domain Glossary](docs/screenshots/08-settings-ui2-terminology-dark.png)

### 9. 端到端加密云同步、外观切换与低频维护折叠收纳（v0.2.1）
支持 **S3 / Cloudflare R2、WebDAV 与本地云盘目录** 三轨同步与 **AES-256-GCM 端到端加密**，所有 API Key 与密钥严格隔离在 Windows OS Keyring 中；即时切换 `Windows | Mac` 窗口样式，网络代理、本地恢复快照与更新诊断按极简原则收纳于原生 `<details>` 折叠面板中。

![Settings Center UI 2.0 — Sync, E2E Encryption & Window Chrome Switcher](docs/screenshots/09-settings-sync-chrome-light.png)

---

## 核心能力速览

| 模块 | 核心特性 |
| :--- | :--- |
| **原生桌面宿主** | Tauri v2（Rust + Windows WebView2），安装包 < 10 MiB，单实例多标签页、温和 `.pdf` 右键「打开方式」（不抢占默认关联）、零拷贝文件读取、无 CORS 代理 |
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

# 3) 运行全量类型检查、前端单测（506 用例）与 Rust 单测（144 用例）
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
refpin-desktop/
├── backend/                 # Rust 核心库：SQLite WAL/FTS5、OS Keyring、五源学术聚合、ONNX 版面解析、S3/R2 & WebDAV 同步、577 词术语库
├── src-tauri/               # Tauri v2 桌面宿主：IPC 命令、单实例多标签、无边框尖角 DWM 顶栏、安全外部链接白名单
├── src/
│   ├── domain/              # 桌面端领域类型与配置契约
│   ├── engine/              # PDF 解析、首页扉页识别、双通道引用识别、术语抽取、回链、自动裁图引擎
│   ├── platform/            # Tauri / Web 统一宿主适配层（desktopAdapter）
│   ├── state/               # 按更新频率拆分的 Zustand Stores（多标签严格隔离）
│   ├── services/            # 论文会话、SQLite 持久化翻译、学术检索辅助、笔记/ZIP 导出
│   ├── ui/                  # 原生 <dialog> ModalDialog、ToastViewport 等基础原语
│   └── features/            # reader / pinboard / peek / translation / terms / overlays / paper-index / tabs / annotations
├── eval/                    # 可复现引用识别与沉浸排版评测集
├── docs/screenshots/        # 全功能前端视觉截图（01–09）
└── public/                  # PDF.js CMap、标准字体与中英内置试读样张
```

## License

MIT — 详见 [LICENSE](./LICENSE)。最初衍生自 [xxxpixel-x/RefPin](https://github.com/xxxpixel-x/RefPin)（MIT 许可证）。
