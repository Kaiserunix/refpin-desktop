import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { findBrowserBinary, launchHeadlessCdp } from '../eval/immersive/cdpClient.mjs';
import { resolveCorpusPdfPath } from '../eval/immersive/corpusPaths.mjs';
import { computeRegionPixelMae, decodePng, sampleCornerBackgroundRgb } from '../eval/immersive/pngDiff.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const corpusDir = join(rootDir, 'eval', 'immersive-corpus');
const manifestPath = join(corpusDir, 'manifest.json');
const goldenPath = join(corpusDir, 'golden-zones.json');

const { values: cli } = parseArgs({
  options: {
    url: { type: 'string' },
    paper: { type: 'string' },
    pages: { type: 'string' },
    themes: { type: 'string', default: 'light,sepia,dark' },
    stress: { type: 'string', default: '1.08' },
    ruby: { type: 'string', default: 'smart' },
    out: { type: 'string', default: join(rootDir, 'eval', 'immersive', 'proofs') },
    'max-pages': { type: 'string' },
    smoke: { type: 'boolean', default: false },
    'check-browser': { type: 'boolean', default: false },
  },
});

// Quick browser detection diagnostic mode
if (cli['check-browser']) {
  const detected = findBrowserBinary();
  if (!detected) {
    console.error('No local Microsoft Edge or Chrome binary found.');
    process.exit(1);
  }
  console.log(`Detected browser: ${detected.kind} -> ${detected.executablePath}`);
  process.exit(0);
}

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const goldenFile = JSON.parse(await readFile(goldenPath, 'utf8'));

const themes = cli.themes
  .split(',')
  .map((s) => s.trim())
  .filter((t) => t === 'light' || t === 'sepia' || t === 'dark');
if (themes.length === 0) throw new Error('At least one valid theme (light, sepia, dark) is required.');

const stress = Number.isFinite(Number(cli.stress)) ? Number(cli.stress) : 1.08;
if (cli.ruby && !['smart', 'underline', 'all', 'off'].includes(cli.ruby)) {
  throw new Error(`Invalid --ruby "${cli.ruby}". Expected smart, underline, all, or off.`);
}
const rubyMode =
  cli.ruby === 'underline' || cli.ruby === 'all' || cli.ruby === 'off' ? cli.ruby : 'smart';
const maxPages = cli['max-pages']
  ? Math.max(1, parseInt(cli['max-pages'], 10))
  : cli.smoke
    ? 1
    : Infinity;

const targetPapers = cli.paper
  ? manifest.papers.filter((p) => p.id === cli.paper)
  : manifest.papers;
if (targetPapers.length === 0) {
  throw new Error(`Unknown --paper "${cli.paper}".`);
}

// Resolve all corpus PDF paths upfront (worktree-safe!)
const resolvedPdfById = new Map();
for (const entry of targetPapers) {
  resolvedPdfById.set(entry.id, resolveCorpusPdfPath(entry, rootDir));
}

function parseCssColor(raw) {
  if (!raw) return null;
  const m = raw.match(/rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)/i);
  if (m) return [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3]))];
  return null;
}

/**
 * Start an ephemeral Vite dev server that also mounts `/__eval_pdf__/<paperId>.pdf`
 * so linked git worktrees serve main-tree corpus PDFs with zero extra copies.
 */
async function startEvalViteServer() {
  const server = await createServer({
    root: rootDir,
    server: {
      port: 0,
      strictPort: false,
      host: '127.0.0.1',
      hmr: false,
    },
    plugins: [
      {
        name: 'refpin-eval-corpus-middleware',
        configureServer(srv) {
          srv.middlewares.use(async (req, res, next) => {
            const match = req.url?.match(/^\/__eval_pdf__\/([a-z0-9-]+)\.pdf(?:\?|$)/i);
            if (!match) return next();
            const absPath = resolvedPdfById.get(match[1]);
            if (!absPath || !existsSync(absPath)) {
              res.statusCode = 404;
              res.end('Not Found');
              return;
            }
            try {
              const bytes = await readFile(absPath);
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/pdf');
              res.setHeader('Content-Length', String(bytes.length));
              res.end(bytes);
            } catch (err) {
              res.statusCode = 500;
              res.end(String(err));
            }
          });
        },
      },
    ],
  });
  await server.listen();
  const addr = server.httpServer?.address();
  const port = typeof addr === 'object' && addr ? addr.port : 1420;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

/**
 * Wait until the target PDF page sheet has rendered its canvas (and overlays if mode=overlay),
 * then measure exact DOM bounding rect, block overflow count, fonts, and computed colors.
 */
async function waitForPageAndAuditDom(client, pageNumber, mode, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastState = null;

  while (Date.now() < deadline) {
    lastState = await client.evaluate(`(() => {
      const sheet = document.querySelector('[data-page="${pageNumber}"]');
      if (!sheet) return { found: false, readyFlag: Boolean(window.__REFPIN_EVAL_READY__) };
      sheet.scrollIntoView({ block: 'start', inline: 'center' });
      const canvas = sheet.querySelector('canvas');
      const canvasReady = Boolean(canvas && canvas.width > 0 && canvas.height > 0);
      const overlayNodes = Array.from(sheet.querySelectorAll('[data-overlay-block-id]'));
      const fallbackOverlayNodes = overlayNodes.length
        ? overlayNodes
        : Array.from(sheet.querySelectorAll('.z-\\\\[8\\\\] > div'));
      const readyFlag = Boolean(window.__REFPIN_EVAL_READY__);
      const rect = sheet.getBoundingClientRect();
      return {
        found: true,
        canvasReady,
        readyFlag,
        overlayCount: fallbackOverlayNodes.length,
        sheetRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    })()`);

    if (lastState?.found && lastState.canvasReady) {
      if (mode === 'off') {
        if (lastState.readyFlag || Date.now() > deadline - timeoutMs + 16000) break;
      } else {
        if (lastState.readyFlag && lastState.overlayCount > 0) break;
        if (lastState.overlayCount > 0 && Date.now() > deadline - timeoutMs + 4000) break;
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  // Give browser 2 animation frames to flush composite layers
  await client.evaluate(
    `new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`,
  );

  const audit = await client.evaluate(`(() => {
    const sheet = document.querySelector('[data-page="${pageNumber}"]');
    if (!sheet) return { found: false };
    sheet.scrollIntoView({ block: 'start', inline: 'center' });
    const rect = sheet.getBoundingClientRect();
    const nodes = Array.from(sheet.querySelectorAll('[data-overlay-block-id]'));
    const blocks = nodes.length ? nodes : Array.from(sheet.querySelectorAll('.z-\\\\[8\\\\] > div'));
    let overflowCount = 0;
    let minFontPx = 16;
    let rubyTermCount = 0;
    let rubyVisibleCount = 0;
    let rubySuppressedCount = 0;
    let rubyTopClipCount = 0;
    const surfaces = [];
    const inks = [];
    const overflows = [];
    const rubyTopClips = [];

    for (const el of blocks) {
      const style = getComputedStyle(el);
      const blockRect = el.getBoundingClientRect();
      const isOverflowClipped =
        style.overflow === 'hidden' ||
        style.overflow === 'clip' ||
        style.overflowY === 'hidden' ||
        style.overflowY === 'clip';
      const fontSize = parseFloat(style.fontSize) || 12;
      if (fontSize < minFontPx) minFontPx = fontSize;
      surfaces.push(style.backgroundColor);
      inks.push(style.color);
      const blockId = el.getAttribute('data-overlay-block-id') || '';
      if (el.scrollHeight > el.clientHeight + 1) {
        overflowCount++;
        overflows.push({
          id: blockId,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          fontSize,
        });
      }

      const rubyTerms = Array.from(el.querySelectorAll('.overlay-ruby-term'));
      rubyTermCount += rubyTerms.length;

      const rubyRts = Array.from(el.querySelectorAll('.overlay-ruby-rt, .overlay-ruby-term rt'));
      for (const rt of rubyRts) {
        const rtStyle = getComputedStyle(rt);
        const rtRect = rt.getBoundingClientRect();
        const isVisible =
          rtStyle.display !== 'none' &&
          rtStyle.visibility !== 'hidden' &&
          rtRect.width > 0 &&
          rtRect.height > 0;
        if (!isVisible) {
          rubySuppressedCount++;
          continue;
        }
        rubyVisibleCount++;
        if (isOverflowClipped && rtRect.top < blockRect.top - 1) {
          rubyTopClipCount++;
          rubyTopClips.push({
            blockId,
            rtText: (rt.textContent || '').trim(),
            rtTop: Math.round(rtRect.top * 100) / 100,
            blockTop: Math.round(blockRect.top * 100) / 100,
            deltaPx: Math.round((blockRect.top - rtRect.top) * 100) / 100,
          });
        }
      }
    }

    const rootStyle = getComputedStyle(document.documentElement);
    return {
      found: true,
      readyFlag: Boolean(window.__REFPIN_EVAL_READY__),
      hasFigureGuardCanvas: Boolean(sheet.querySelector('[data-figure-guard="true"]')),
      sheetRect: {
        x: Math.max(0, rect.x + window.scrollX),
        y: Math.max(0, rect.y + window.scrollY),
        width: rect.width,
        height: rect.height,
      },
      blockCount: blocks.length,
      overflowCount,
      overflows: overflows.slice(0, 10),
      minFontPx: blocks.length ? minFontPx : 12,
      rubyTermCount,
      rubyVisibleCount,
      rubySuppressedCount,
      rubyTopClipCount,
      rubyTopClips: rubyTopClips.slice(0, 10),
      sampleSurface: surfaces[0] || rootStyle.getPropertyValue('--pdf-page-surface').trim() || getComputedStyle(sheet).backgroundColor,
      sampleInk: inks[0] || rootStyle.getPropertyValue('--paper-ink').trim() || getComputedStyle(document.body).color,
    };
  })()`);

  return audit;
}

await mkdir(cli.out, { recursive: true });

let viteHandle = null;
let baseUrl = cli.url;
if (!baseUrl) {
  viteHandle = await startEvalViteServer();
  baseUrl = viteHandle.baseUrl;
}

// Import color math helpers from scoring.ts via Vite SSR when available, else inline fallback
let srgbDeltaE;
let wcagContrastRatio;
if (viteHandle) {
  const scoringMod = await viteHandle.server.ssrLoadModule('/eval/immersive/scoring.ts');
  srgbDeltaE = scoringMod.srgbDeltaE;
  wcagContrastRatio = scoringMod.wcagContrastRatio;
} else {
  const ssrVite = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const scoringMod = await ssrVite.ssrLoadModule('/eval/immersive/scoring.ts');
    srgbDeltaE = scoringMod.srgbDeltaE;
    wcagContrastRatio = scoringMod.wcagContrastRatio;
  } finally {
    await ssrVite.close();
  }
}

const cdpSession = await launchHeadlessCdp({ width: 1440, height: 1500 });
console.log(`CDP browser active: ${cdpSession.browser.kind} (${cdpSession.browser.executablePath}) -> ${baseUrl}`);

const proofSummary = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  browser: cdpSession.browser,
  themes,
  stressFactor: stress,
  rubyMode,
  papers: {},
  captures: [],
};

try {
  const { client } = cdpSession;

  for (const entry of targetPapers) {
    const goldenPaper = goldenFile.papers?.[entry.id];
    const requestedPages = cli.pages
      ? cli.pages.split(',').map((s) => parseInt(s.trim(), 10)).filter(Number.isFinite)
      : Object.keys(goldenPaper?.pages ?? { '1': {} }).map((k) => Number(k));
    const pageList = requestedPages.slice(0, maxPages);

    const pdfUrl = cli.url ? `/${entry.path}` : `/__eval_pdf__/${entry.id}.pdf`;

    const paperMaeValues = [];
    const paperSeamValues = [];
    const paperContrastValues = [];
    let paperDomOverflows = 0;
    let paperDomBlocks = 0;
    let paperMinFont = 16;
    let paperRubyTotal = 0;
    let paperRubyVisible = 0;
    let paperRubySuppressed = 0;
    let paperRubyTopClips = 0;
    const themeResults = [];

    for (const pageNumber of pageList) {
      const goldenPage = goldenPaper?.pages?.[String(pageNumber)];
      const protectedRegions = goldenPage
        ? [
            ...goldenPage.figures.map((z) => z.rect),
            ...goldenPage.charts.map((z) => z.rect),
            ...goldenPage.tables.map((z) => z.rect),
            ...goldenPage.equations.map((z) => z.rect),
          ]
        : [];

      for (const theme of themes) {
        const offUrl = `${baseUrl}/?evalPdf=${encodeURIComponent(pdfUrl)}&mode=off&theme=${theme}&keepFigureColor=true&page=${pageNumber}&evalStress=${stress}&ruby=${encodeURIComponent(rubyMode)}`;
        await client.navigate(offUrl);
        const offAudit = await waitForPageAndAuditDom(client, pageNumber, 'off');

        if (!offAudit?.found) {
          proofSummary.captures.push({
            paperId: entry.id,
            pageNumber,
            theme,
            status: 'skipped-eval-hook-inactive',
            note: 'Target [data-page] not mounted in mode=off (ensure W9 ?evalPdf= harness is merged).',
          });
          continue;
        }

        const offPngBuf = await client.captureScreenshot({
          clip: {
            x: offAudit.sheetRect.x,
            y: offAudit.sheetRect.y,
            width: Math.max(1, offAudit.sheetRect.width),
            height: Math.max(1, offAudit.sheetRect.height),
            scale: 1,
          },
        });

        const ovUrl = `${baseUrl}/?evalPdf=${encodeURIComponent(pdfUrl)}&mode=overlay&theme=${theme}&keepFigureColor=true&page=${pageNumber}&evalStress=${stress}&ruby=${encodeURIComponent(rubyMode)}`;
        await client.navigate(ovUrl);
        const ovAudit = await waitForPageAndAuditDom(client, pageNumber, 'overlay');

        if (!ovAudit?.found) {
          proofSummary.captures.push({
            paperId: entry.id,
            pageNumber,
            theme,
            status: 'skipped-eval-hook-inactive',
            note: 'Target [data-page] not mounted in mode=overlay.',
          });
          continue;
        }

        const ovPngBuf = await client.captureScreenshot({
          clip: {
            x: ovAudit.sheetRect.x,
            y: ovAudit.sheetRect.y,
            width: Math.max(1, ovAudit.sheetRect.width),
            height: Math.max(1, ovAudit.sheetRect.height),
            scale: 1,
          },
        });

        const offFile = `${entry.id}-p${pageNumber}-${theme}-off.png`;
        const ovFile = `${entry.id}-p${pageNumber}-${theme}-overlay.png`;
        await writeFile(join(cli.out, offFile), offPngBuf);
        await writeFile(join(cli.out, ovFile), ovPngBuf);

        const decodedOff = decodePng(offPngBuf);
        const decodedOv = decodePng(ovPngBuf);
        const diff = computeRegionPixelMae(decodedOff, decodedOv, protectedRegions);

        const paperBgRgb = sampleCornerBackgroundRgb(decodedOff);
        const surfaceRgb = parseCssColor(ovAudit.sampleSurface) ?? paperBgRgb;
        const inkRgb = parseCssColor(ovAudit.sampleInk) ?? (theme === 'dark' ? [236, 233, 226] : [28, 25, 23]);
        const seamDeltaE = srgbDeltaE(surfaceRgb, paperBgRgb);
        const contrast = wcagContrastRatio(inkRgb, surfaceRgb);

        const rubyTermCount = ovAudit.rubyTermCount ?? 0;
        const rubyVisibleCount = ovAudit.rubyVisibleCount ?? 0;
        const rubySuppressedCount = ovAudit.rubySuppressedCount ?? 0;
        const rubyTopClipCount = ovAudit.rubyTopClipCount ?? 0;

        paperMaeValues.push(diff.maePct);
        paperSeamValues.push(seamDeltaE);
        paperContrastValues.push(contrast);
        paperDomOverflows += ovAudit.overflowCount;
        paperDomBlocks += ovAudit.blockCount;
        if (ovAudit.minFontPx < paperMinFont) paperMinFont = ovAudit.minFontPx;
        paperRubyTotal += rubyTermCount;
        paperRubyVisible += rubyVisibleCount;
        paperRubySuppressed += rubySuppressedCount;
        paperRubyTopClips += rubyTopClipCount;

        themeResults.push({
          theme,
          pageNumber,
          chartPixelMaePct: diff.maePct,
          changedPixelPct: diff.changedPixelPct,
          protectedPixels: diff.totalPixels,
          seamDeltaE,
          wcagContrast: contrast,
          domOverflowCount: ovAudit.overflowCount,
          domBlockCount: ovAudit.blockCount,
          minFontPx: ovAudit.minFontPx,
          rubyTermCount,
          rubyVisibleCount,
          rubySuppressedCount,
          rubyTopClipCount,
          hasFigureGuardCanvas: ovAudit.hasFigureGuardCanvas,
        });

        proofSummary.captures.push({
          paperId: entry.id,
          pageNumber,
          theme,
          rubyMode,
          status: 'captured',
          offPng: offFile,
          overlayPng: ovFile,
          chartPixelMaePct: diff.maePct,
          changedPixelPct: diff.changedPixelPct,
          seamDeltaE,
          wcagContrast: contrast,
          domOverflowCount: ovAudit.overflowCount,
          domBlockCount: ovAudit.blockCount,
          minFontPx: ovAudit.minFontPx,
          rubyTermCount,
          rubyVisibleCount,
          rubySuppressedCount,
          rubyTopClipCount,
          rubyTopClips: ovAudit.rubyTopClips ?? [],
        });

        console.log(
          `  [${entry.id} p${pageNumber} ${theme}] ChartPixelMAE=${diff.maePct.toFixed(4)}% | DOM overflow=${ovAudit.overflowCount}/${ovAudit.blockCount} | ruby=${rubyVisibleCount}/${rubyTermCount} (topClip=${rubyTopClipCount}) | seamΔE=${seamDeltaE.toFixed(2)} | WCAG=${contrast.toFixed(1)}:1`,
        );
      }
    }

    if (paperMaeValues.length > 0) {
      proofSummary.papers[entry.id] = {
        paperId: entry.id,
        meanChartPixelMaePct:
          Math.round((paperMaeValues.reduce((a, b) => a + b, 0) / paperMaeValues.length) * 10000) / 10000,
        maxChartPixelMaePct: Math.max(...paperMaeValues),
        meanSeamDeltaE:
          Math.round((paperSeamValues.reduce((a, b) => a + b, 0) / paperSeamValues.length) * 100) / 100,
        minWcagContrast: Math.min(...paperContrastValues),
        domOverflowCount: paperDomOverflows,
        domBlockCount: paperDomBlocks,
        minFontPx: paperMinFont,
        rubyMode,
        rubyTotalCount: paperRubyTotal,
        rubyVisibleCount: paperRubyVisible,
        rubySuppressedCount: paperRubySuppressed,
        rubyTopClipCount: paperRubyTopClips,
        themes: themeResults,
      };
    }
  }

  const summaryPath = join(cli.out, 'proof-summary.json');
  await writeFile(summaryPath, JSON.stringify(proofSummary, null, 2) + '\n', 'utf8');
  console.log(`\nWrote visual proof summary: ${summaryPath}`);
} finally {
  await cdpSession.close();
  if (viteHandle) {
    await viteHandle.server.close();
  }
}
