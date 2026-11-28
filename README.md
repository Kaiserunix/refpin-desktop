# RefPin Desktop · 浮页（Windows 桌面版）

面向 Windows 的**小而美双语学术精读器**，重构自开源项目 [xxxpixel-x/RefPin](https://github.com/xxxpixel-x/RefPin)（MIT 许可证）。

## 产品定位与设计边界

- **是什么**：双击即开的 Windows 学术精读器，聚焦两大核心能力：
  1. **引用不翻页 & 空间对照**：悬停/点击正文中的 `Fig.`、`Table`、`Eq.`、`[ref]`、缩写术语就地预览，并可钉入右侧钉板并排对照、一键跳回原行；
  2. **一等公民双语翻译**：支持 **原位译文覆盖** 与 **右侧流式双语伴读**，自动注入论文术语表保持专业名词统一，译文按段落哈希永久缓存于本地 **SQLite**（二次打开秒出、不重复计费），并发批量调度，支持 BYOK（DeepSeek / 硅基流动 / OpenAI）与本地 Ollama。
- **轻量出口**：一键复制 Markdown 笔记或导出含 2.5× 高清裁切图表的 ZIP 包，可直接喂给 AI 制作 PPT 或研究汇报。
- **明确不做什么**：不做通用 PDF 编辑/合并/签章工具，不做重型文献库（不替代 Zotero），不维护臃肿的浏览器扩展多端副本。

## 技术架构

- **桌面宿主**：Tauri v2（Rust + Windows WebView2），支持 `.pdf` 文件关联、单实例多标签页唤起、零拷贝二进制读取、无 CORS 限制的 HTTP 代理与本地 SQLite（WAL 模式）。
- **核心引擎**：复用并保留上游经过验证的 `src/engine/`（PDF.js 4.8 解析、双通道引用识别、术语抽取、回链、自动裁图）与 `eval/` 引用评测集。
- **前端架构**：React 18 + TypeScript + Tailwind CSS + 按域拆分的 Zustand Stores（`tabsStore`、`preferencesStore`、`layoutStore`、`overlayStore`），消除顶层高频重渲染与拖拽同步落盘卡顿。

## 快速开始

需要 Node.js 20+、pnpm、Rust 工具链与 Windows WebView2（Win10/11 已自带）：

```powershell
pnpm install

# 1) 仅运行前端（浏览器快速预览）
pnpm dev

# 2) 启动完整 Windows 桌面应用（Tauri v2 + SQLite + 本地文件直读）
pnpm tauri:dev

# 3) 运行单元测试与类型/构建校验
pnpm test
pnpm build

# 4) 打包 Windows 安装程序（NSIS / MSI）
pnpm tauri:build
```

## 目录结构

```text
RefPin-Desktop/
├── src-tauri/               # Rust 桌面宿主：SQLite、文件读取、无 CORS HTTP、单实例多 Tab
├── src/
│   ├── domain/              # 桌面端领域类型与翻译配置模型
│   ├── engine/              # PDF 解析、引用/术语/回链/裁图引擎及单元测试
│   ├── platform/            # Tauri / Web 统一宿主适配层（desktopAdapter）
│   ├── state/               # 按更新频率拆分的 Zustand Stores
│   ├── services/            # 论文会话管理、SQLite 缓存翻译引擎、笔记/ZIP 导出、Scholar 补全
│   ├── ui/                  # 原生 <dialog> ModalDialog、ToastViewport 等基础原语
│   └── features/            # tabs / reader / translation / pinboard / paper-index / peek
├── eval/                    # 可复现引用识别评测集
└── public/                  # PDF.js CMap、标准字体与内置样张
```
