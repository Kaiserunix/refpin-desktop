import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pdfjs from 'pdfjs-dist';
import { createServer } from 'vite';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const corpusDir = join(rootDir, 'eval', 'immersive-corpus');
const manifestPath = join(corpusDir, 'manifest.json');
const reportPath = join(corpusDir, 'baseline-report.json');

const pdfjsDir = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const OPS = pdfjs.OPS;

function isNearWhiteColor(args) {
  if (!args || args.length === 0) return false;
  if (typeof args[0] === 'string') {
    const hex = args[0].trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(hex)) {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return r >= 245 && g >= 245 && b >= 245;
    }
    return false;
  }
  if (args.length === 1 && typeof args[0] === 'number') {
    return args[0] >= 0.96 || args[0] >= 245;
  }
  if (args.length >= 3 && args.every((v) => typeof v === 'number')) {
    const scale = args[0] <= 1 && args[1] <= 1 && args[2] <= 1 ? 255 : 1;
    return args[0] * scale >= 245 && args[1] * scale >= 245 && args[2] * scale >= 245;
  }
  return false;
}

function transformBboxToNorm(bbox, ctm, viewport) {
  const [minX, minY, maxX, maxY] = bbox;
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
  const m = pdfjs.Util.transform(viewport.transform, ctm);
  const corners = [
    [minX, minY],
    [maxX, minY],
    [minX, maxY],
    [maxX, maxY],
  ];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [cx, cy] of corners) {
    const vx = m[0] * cx + m[2] * cy + m[4];
    const vy = m[1] * cx + m[3] * cy + m[5];
    if (vx < x0) x0 = vx;
    if (vx > x1) x1 = vx;
    if (vy < y0) y0 = vy;
    if (vy > y1) y1 = vy;
  }
  const nx0 = Math.max(0, Math.min(1, x0 / viewport.width));
  const ny0 = Math.max(0, Math.min(1, y0 / viewport.height));
  const nx1 = Math.max(0, Math.min(1, x1 / viewport.width));
  const ny1 = Math.max(0, Math.min(1, y1 / viewport.height));
  return {
    x: nx0,
    y: ny0,
    width: Math.max(0, nx1 - nx0),
    height: Math.max(0, ny1 - ny0),
  };
}

function bboxFromConstructPathArgs(args) {
  if (Array.isArray(args?.[2]) && args[2].length === 4 && args[2].every(Number.isFinite)) {
    return args[2];
  }
  const coords = args?.[1];
  if (!Array.isArray(coords) || coords.length < 2) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < coords.length; i += 2) {
    const x = coords[i];
    const y = coords[i + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) return null;
  return [minX, minY, maxX, maxY];
}

function rectsOverlap(a, b, padX = 0, padY = 0) {
  return (
    a.x - padX <= b.x + b.width &&
    a.x + a.width + padX >= b.x &&
    a.y - padY <= b.y + b.height &&
    a.y + a.height + padY >= b.y
  );
}

function overlapArea(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function rectArea(r) {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

function unionRect(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

function isRectCenterInside(inner, outer, margin = 0.004) {
  const cx = inner.x + inner.width / 2;
  const cy = inner.y + inner.height / 2;
  return (
    cx >= outer.x - margin &&
    cx <= outer.x + outer.width + margin &&
    cy >= outer.y - margin &&
    cy <= outer.y + outer.height + margin
  );
}

function isLineRule(r) {
  const thinH = r.height <= 0.005 && r.width >= 0.06;
  const thinV = r.width <= 0.005 && r.height >= 0.04;
  return thinH || thinV;
}

function isPageEdgeDecoration(r) {
  // Running header/footer horizontal rules or tiny page frame margins
  if (r.height <= 0.006 && (r.y < 0.075 || r.y > 0.92)) return true;
  if (r.width > 0.92 && r.height > 0.92) return true;
  return false;
}

/**
 * Extract painted image & vector primitives from a PDF page operator list.
 * Returns both raw primitives (for synthetic ink rasterization) and clustered
 * visual graphic / chart / diagram regions (independent of caption heuristics).
 */
async function extractPageGraphics(page) {
  const viewport = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  let fillWhite = false;
  let strokeWhite = false;
  let pendingPathBbox = null;

  const images = [];
  const vectorPaths = [];
  const inkRects = [];

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];

    if (fn === OPS.save) {
      stack.push([ctm.slice(), fillWhite, strokeWhite]);
    } else if (fn === OPS.restore) {
      const prev = stack.pop();
      if (prev) [ctm, fillWhite, strokeWhite] = prev;
    } else if (fn === OPS.transform) {
      if (Array.isArray(args) && args.length === 6) {
        ctm = pdfjs.Util.transform(ctm, args);
      }
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push([ctm.slice(), fillWhite, strokeWhite]);
      if (Array.isArray(args?.[0]) && args[0].length === 6) {
        ctm = pdfjs.Util.transform(ctm, args[0]);
      }
    } else if (fn === OPS.paintFormXObjectEnd) {
      const prev = stack.pop();
      if (prev) [ctm, fillWhite, strokeWhite] = prev;
    } else if (fn === OPS.setFillRGBColor || fn === OPS.setFillGray) {
      fillWhite = isNearWhiteColor(args);
    } else if (fn === OPS.setStrokeRGBColor || fn === OPS.setStrokeGray) {
      strokeWhite = isNearWhiteColor(args);
    } else if (fn === OPS.setFillCMYKColor) {
      fillWhite = Array.isArray(args) && args.length === 4 && args.every((v) => v <= 0.02);
    } else if (fn === OPS.setStrokeCMYKColor) {
      strokeWhite = Array.isArray(args) && args.length === 4 && args.every((v) => v <= 0.02);
    } else if (fn === OPS.constructPath) {
      pendingPathBbox = bboxFromConstructPathArgs(args);
    } else if (fn === OPS.endPath) {
      pendingPathBbox = null;
    } else if (
      fn === OPS.stroke ||
      fn === OPS.closeStroke ||
      fn === OPS.fill ||
      fn === OPS.eoFill ||
      fn === OPS.fillStroke ||
      fn === OPS.eoFillStroke ||
      fn === OPS.closeFillStroke ||
      fn === OPS.closeEOFillStroke
    ) {
      if (pendingPathBbox) {
        const isStroke = fn === OPS.stroke || fn === OPS.closeStroke;
        const isFill = fn === OPS.fill || fn === OPS.eoFill;
        const visible = isStroke ? !strokeWhite : isFill ? !fillWhite : (!fillWhite || !strokeWhite);
        if (visible) {
          const rect = transformBboxToNorm(pendingPathBbox, ctm, viewport);
          if (rect && (rect.width > 0.001 || rect.height > 0.001)) {
            if (!(rect.width > 0.9 && rect.height > 0.9)) {
              inkRects.push(rect);
              if (!isPageEdgeDecoration(rect)) {
                vectorPaths.push(rect);
              }
            }
          }
        }
        pendingPathBbox = null;
      }
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject ||
      fn === OPS.paintImageXObjectRepeat
    ) {
      const rect = transformBboxToNorm([0, 0, 1, 1], ctm, viewport);
      if (rect && rect.width > 0.015 && rect.height > 0.015 && !(rect.width > 0.9 && rect.height > 0.9)) {
        images.push(rect);
        inkRects.push(rect);
      }
    }
  }

  // Cluster vector paths + images into visual graphic regions
  // Exclude tiny isolated inline math fraction bars/underlines (width < 0.035 && height < 0.006)
  const primitives = [
    ...images.map((r) => ({ rect: r, kind: 'image' })),
    ...vectorPaths
      .filter((r) => !(r.width < 0.035 && r.height < 0.006))
      .map((r) => ({ rect: r, kind: isLineRule(r) ? 'rule' : 'vector' })),
  ];

  // Iterative single-linkage merge with small proximity tolerance
  const clusters = primitives.map((p) => ({
    rect: p.rect,
    imageCount: p.kind === 'image' ? 1 : 0,
    vectorCount: p.kind === 'vector' ? 1 : 0,
    ruleCount: p.kind === 'rule' ? 1 : 0,
  }));

  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        // Use tighter gap when both are pure horizontal rules so distant table rules don't merge across body text
        const bothPureRules =
          clusters[i].imageCount === 0 &&
          clusters[i].vectorCount === 0 &&
          clusters[j].imageCount === 0 &&
          clusters[j].vectorCount === 0;
        const padX = bothPureRules ? 0.01 : 0.022;
        const padY = bothPureRules ? 0.015 : 0.02;
        if (rectsOverlap(clusters[i].rect, clusters[j].rect, padX, padY)) {
          clusters[i].rect = unionRect(clusters[i].rect, clusters[j].rect);
          clusters[i].imageCount += clusters[j].imageCount;
          clusters[i].vectorCount += clusters[j].vectorCount;
          clusters[i].ruleCount += clusters[j].ruleCount;
          clusters.splice(j, 1);
          merged = true;
          j--;
        }
      }
    }
  }

  // Keep substantial figure/chart/diagram regions (not single footnote separator lines
  // and not pure axis-aligned table rule grids).
  const graphicRegions = clusters.filter((c) => {
    const area = rectArea(c.rect);
    if (c.imageCount >= 1 && c.rect.width >= 0.05 && c.rect.height >= 0.035) return true;
    const isMostlyRules = c.ruleCount >= 2 && c.vectorCount <= Math.max(6, c.ruleCount * 1.5);
    if (isMostlyRules) return false;
    if (c.vectorCount >= 12 && c.rect.width >= 0.08 && c.rect.height >= 0.05 && area >= 0.008) return true;
    return false;
  });

  // Table rule grids: clusters dominated by horizontal/vertical rules
  const ruleGroups = clusters.filter((c) => {
    if (c.imageCount > 0) return false;
    const isMostlyRules = c.ruleCount >= 2 && c.vectorCount <= Math.max(6, c.ruleCount * 1.5);
    return isMostlyRules && c.rect.width >= 0.2 && c.rect.height >= 0.02;
  });

  return { images, vectorPaths, inkRects, graphicRegions, ruleGroups };
}

/**
 * Install a minimal global `document` canvas shim + proxy PDFDocumentProxy so
 * unmodified `src/engine/assetExtractor.ts` can execute its exact pixel-scanning
 * algorithm in Node.js against a synthetic ink bitmap built from PDF.js operator
 * lists + text boxes.
 */
function installInkCanvasShim() {
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') return {};
      const canvas = {
        width: 0,
        height: 0,
        _rgba: null,
        getContext() {
          return {
            _canvas: canvas,
            getImageData(_x, _y, w, h) {
              const data = canvas._rgba ?? new Uint8ClampedArray(w * h * 4).fill(255);
              return { width: w, height: h, data };
            },
            drawImage() {},
          };
        },
        toDataURL(type) {
          return `data:${type || 'image/png'};base64,`;
        },
      };
      return canvas;
    },
  };
}

function createInkRenderDocProxy(doc, graphicsByPage, linesByPage) {
  return new Proxy(doc, {
    get(target, prop, receiver) {
      if (prop === 'getPage') {
        return async (pageNumber) => {
          const page = await target.getPage(pageNumber);
          return new Proxy(page, {
            get(pTarget, pProp, pReceiver) {
              if (pProp === 'render') {
                return ({ canvasContext, viewport }) => {
                  const canvas = canvasContext._canvas;
                  const w = Math.max(1, Math.ceil(viewport.width));
                  const h = Math.max(1, Math.ceil(viewport.height));
                  canvas.width = w;
                  canvas.height = h;
                  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);

                  const paintRect = (r, minPx = 1) => {
                    const x0 = Math.max(0, Math.floor(r.x * w));
                    const y0 = Math.max(0, Math.floor(r.y * h));
                    const x1 = Math.min(w - 1, Math.max(x0 + minPx - 1, Math.ceil((r.x + r.width) * w)));
                    const y1 = Math.min(h - 1, Math.max(y0 + minPx - 1, Math.ceil((r.y + r.height) * h)));
                    for (let y = y0; y <= y1; y++) {
                      const row = y * w;
                      for (let x = x0; x <= x1; x++) {
                        const off = (row + x) * 4;
                        rgba[off] = 0;
                        rgba[off + 1] = 0;
                        rgba[off + 2] = 0;
                      }
                    }
                  };

                  const g = graphicsByPage[pageNumber];
                  if (g) {
                    for (const r of g.inkRects) paintRect(r, 2);
                  }
                  const lines = linesByPage[pageNumber] ?? [];
                  for (const line of lines) {
                    paintRect(line.rect, 2);
                  }

                  canvas._rgba = rgba;
                  return { promise: Promise.resolve(), cancel() {} };
                };
              }
              const val = Reflect.get(pTarget, pProp, pReceiver);
              return typeof val === 'function' ? val.bind(pTarget) : val;
            },
          });
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });
}

// Broad caption matcher (including Roman-numeral TABLE I / FIG. 1 / Fig 1.) to detect captions missed by engine
const BROAD_CAPTION_RE =
  /^(?:FIG(?:URE)?\.?|Fig(?:ure)?\.?|TABLE|Tab(?:le)?\.?)\s*(?:(\d+(?:[.\-–]\d+)?[a-zA-Z]?)|([IVXLCDM]+))\s*([.:—–-]|$)/;
const PROSE_AFTER_BROAD_RE =
  /^(?:shows?|illustrates?|presents?|depicts?|summarizes?|reports?|lists?|gives?|compares?|demonstrates?|is|are|were|was|can|will|and|in|of|to)\b/i;

function detectBroadCaption(lineText) {
  const t = lineText.trim();
  const m = t.match(BROAD_CAPTION_RE);
  if (!m) return null;
  const rest = t.slice(m[0].length).trim();
  if (PROSE_AFTER_BROAD_RE.test(rest)) return null;
  if (!m[3] && rest.length < 10) return null;
  // Require punctuation or uppercase/label after Roman numeral to avoid "Table I in Section 2"
  if (m[2] && !m[3]) return null;
  const kind = /^fig/i.test(t) ? 'figure' : 'table';
  const num = (m[1] || m[2]).toUpperCase();
  return { kind, key: `${kind === 'figure' ? 'fig' : 'tab'}-${num.toLowerCase()}`, raw: t };
}

function looksLikeEquationBlock(text) {
  const t = text.trim();
  if (t.length > 260) return false;
  // Ends with standalone equation number like "(1)" or "(12)"
  const endsWithEqNum = /\(\d{1,3}\)\s*$/.test(t);
  const nonSpace = t.replace(/\s+/g, '');
  if (!nonSpace) return false;
  const mathSymbols = (t.match(/[=<>≤≥≈≠±×÷∑∫∏√∂∇∞∈∀∃→←↔λθασβγμνρτφψωΔΣΠΩ^_{}|]/g) || []).length;
  const eqCount = (t.match(/=/g) || []).length;
  const words = t.split(/\s+/).filter((w) => /^[A-Za-z]{3,}$/.test(w));
  if (endsWithEqNum && (eqCount >= 1 || mathSymbols >= 2) && words.length <= 16) return true;
  if (eqCount >= 1 && mathSymbols / nonSpace.length > 0.08 && words.length <= 10) return true;
  return false;
}

function isBodyProseLine(line) {
  const t = line.text.trim();
  if (line.rect.y < 0.06 || line.rect.y > 0.94) return false;
  if (line.rect.width < 0.14) return false;
  if (/^(?:arXiv:|https?:|doi:|©|Copyright|Preprint|Published)/i.test(t)) return false;
  const words = t.split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z'-]{1,}$/.test(w));
  if (words.length < 3) return false;
  const nonSpace = t.replace(/\s+/g, '');
  const letters = (nonSpace.match(/[A-Za-z]/g) || []).length;
  if (letters / Math.max(1, nonSpace.length) < 0.65) return false;
  return true;
}

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
installInkCanvasShim();

const vite = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
});

try {
  const { extractPageLines } = await vite.ssrLoadModule('/src/engine/pdfLoader.ts');
  const { isTwoColumnPage, isInsideRefRange } = await vite.ssrLoadModule('/src/engine/utils.ts');
  const { parseReferences } = await vite.ssrLoadModule('/src/engine/referenceParser.ts');
  const { detectCitations } = await vite.ssrLoadModule('/src/engine/citationDetector.ts');
  const { parseGlossary } = await vite.ssrLoadModule('/src/engine/glossaryParser.ts');
  const { extractAssets, resetAssetCache } = await vite.ssrLoadModule('/src/engine/assetExtractor.ts');
  const { extractPdfPageBlocks } = await vite.ssrLoadModule('/src/engine/pdfParagraphs.ts');
  const { parseCaptionLabel } = await vite.ssrLoadModule('/src/engine/captionLabel.ts');
  // Restore Node-resolvable workerSrc after pdfLoader.ts sets its browser ?url path.
  pdfjs.GlobalWorkerOptions.workerSrc = import.meta.resolve('pdfjs-dist/build/pdf.worker.mjs');

  const paperReports = [];

  for (const entry of manifest.papers) {
    const absPath = resolve(rootDir, entry.path);
    const bytes = await readFile(absPath);
    const hasPdfHeader = bytes.subarray(0, 1024).includes('%PDF-');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (!hasPdfHeader) throw new Error(`${entry.id}: missing %PDF- header`);
    if (entry.sha256 && sha256 !== entry.sha256) {
      throw new Error(`${entry.id}: sha256 mismatch (got ${sha256}, expected ${entry.sha256})`);
    }

    const task = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      cMapUrl: join(pdfjsDir, 'cmaps') + sep,
      cMapPacked: true,
      standardFontDataUrl: join(pdfjsDir, 'standard_fonts') + sep,
      isEvalSupported: false,
      verbosity: 0,
    });

    try {
      const doc = await task.promise;
      const numPages = doc.numPages;

      const linesByPage = {};
      const graphicsByPage = {};
      const blocksByPage = {};

      let utilsTwoColPages = 0;
      let pdfParaTwoColPages = 0;
      const falseTwoColPages = [];

      for (let p = 1; p <= numPages; p++) {
        const page = await doc.getPage(p);
        const lines = await extractPageLines(page, p);
        linesByPage[p] = lines;
        graphicsByPage[p] = await extractPageGraphics(page);

        const uTwo = isTwoColumnPage(lines);
        const leftLines = lines.filter((l) => l.column === 'left');
        const rightLines = lines.filter((l) => l.column === 'right');
        const pTwo = leftLines.length >= 4 && rightLines.length >= 4;
        if (uTwo) utilsTwoColPages++;
        if (pTwo) pdfParaTwoColPages++;
        if (pTwo && !uTwo) falseTwoColPages.push(p);

        blocksByPage[p] = await extractPdfPageBlocks(doc, p);
      }

      const { referencesMap, refRange } = parseReferences(linesByPage);
      const citationsByPage = await detectCitations(doc, linesByPage, { refRange, referencesMap });
      const glossary = parseGlossary(linesByPage, { refRange, citationsByPage });

      const proxyDoc = createInkRenderDocProxy(doc, graphicsByPage, linesByPage);
      const assetsMap = await extractAssets(proxyDoc, linesByPage, { refRange });
      resetAssetCache(proxyDoc);

      const assetsByKind = { figure: 0, table: 0, equation: 0, algorithm: 0, theorem: 0, section: 0 };
      const assetsByPage = {};
      for (const asset of Object.values(assetsMap)) {
        assetsByKind[asset.kind] = (assetsByKind[asset.kind] || 0) + 1;
        (assetsByPage[asset.pageNumber] ||= []).push(asset);
      }

      // Defect accumulators
      let totalBlocks = 0;
      let headingBlocks = 0;
      let captionBlocks = 0;
      let refSectionBlocks = 0;
      let totalGraphicRegions = 0;

      const figAssetCollisions = [];
      const graphicRegionCollisions = [];
      const chartLabelLeaks = [];
      const tableCollisions = [];
      const equationCovers = [];
      const missedCaptions = [];
      const falseCaptionLabels = [];
      const missedBodyLines = [];
      const crossGutterBlocks = [];
      const giantBlocks = [];

      let totalCitations = 0;
      let citationsInsideBlocks = 0;
      let citationsDedupDropped = 0;
      let totalGlossaryMentions = 0;
      let glossaryLostInsideBlocks = 0;

      const seenBroadCaptions = new Set();

      for (let p = 1; p <= numPages; p++) {
        const lines = linesByPage[p] ?? [];
        const blocks = blocksByPage[p] ?? [];
        const pageAssets = assetsByPage[p] ?? [];
        const pageGraphics = graphicsByPage[p]?.graphicRegions ?? [];
        const pageRules = graphicsByPage[p]?.ruleGroups ?? [];
        const uTwo = isTwoColumnPage(lines);

        totalBlocks += blocks.length;
        totalGraphicRegions += pageGraphics.length;

        const figAssets = pageAssets.filter((a) => a.kind === 'figure');
        const tabAssets = pageAssets.filter((a) => a.kind === 'table');
        const eqAssets = pageAssets.filter((a) => a.kind === 'equation');

        // Check broad captions vs detected assets & extracted caption blocks
        for (const line of lines) {
          if (isInsideRefRange(p, line.rect.y + line.rect.height / 2, refRange)) continue;

          // False-positive prose captions caught by engine's parseCaptionLabel
          const engCap = parseCaptionLabel(line.text);
          if (engCap) {
            const afterLabel = line.text.trim().replace(/^(?:Figure|Fig\.?|Table|Tab\.?)\s*\d+(?:[.\-–]\d+)?[a-zA-Z]?\s*/i, '');
            if (!/^[:：.．(]/.test(afterLabel) && /^[a-z]/.test(afterLabel)) {
              falseCaptionLabels.push({ page: p, label: engCap.label, text: line.text.trim().slice(0, 110) });
            }
          }

          const broad = detectBroadCaption(line.text);
          if (broad && !seenBroadCaptions.has(broad.key)) {
            seenBroadCaptions.add(broad.key);
            const inAssets = Boolean(assetsMap[broad.key]);
            const coveredByCaptionBlock = blocks.some(
              (b) => b.isCaption && overlapArea(line.rect, b.rect) / Math.max(1e-6, rectArea(line.rect)) > 0.3,
            );
            const coveredByAnyBlock = blocks.some(
              (b) => overlapArea(line.rect, b.rect) / Math.max(1e-6, rectArea(line.rect)) > 0.3,
            );
            if (!inAssets || !coveredByCaptionBlock) {
              missedCaptions.push({
                page: p,
                key: broad.key,
                inAssets,
                coveredByCaptionBlock,
                coveredByAnyBlock,
                text: broad.raw.slice(0, 110),
              });
            }
          }
        }

        for (const block of blocks) {
          if (block.isHeading) headingBlocks++;
          if (block.isCaption) captionBlocks++;
          if (isInsideRefRange(p, block.rect.y + block.rect.height / 2, refRange)) {
            refSectionBlocks++;
          }

          const bArea = Math.max(1e-6, rectArea(block.rect));

          // 1) Collisions with assetsMap figure crops
          if (!block.isCaption) {
            for (const fa of figAssets) {
              const inter = overlapArea(block.rect, fa.cropRect);
              if (inter > 0 && (inter / bArea > 0.15 || inter / Math.max(1e-6, rectArea(fa.cropRect)) > 0.03)) {
                figAssetCollisions.push({
                  page: p,
                  assetKey: fa.key,
                  overlapPctOfBlock: Number(((100 * inter) / bArea).toFixed(1)),
                  blockId: block.id,
                  rect: block.rect,
                  text: block.text.slice(0, 110),
                });
                break;
              }
            }

            // 2) Collisions with PDF.js operator-list graphic/chart/image regions
            // Exclude graphic regions that actually overlap a known table crop (>40%) to prevent double-counting tables as figures
            const nonTableGraphics = pageGraphics.filter(
              (g) =>
                !tabAssets.some(
                  (ta) => overlapArea(g.rect, ta.cropRect) / Math.max(1e-6, rectArea(g.rect)) > 0.4,
                ),
            );
            for (const g of nonTableGraphics) {
              const inter = overlapArea(block.rect, g.rect);
              const pctBlock = inter / bArea;
              const pctGraphic = inter / Math.max(1e-6, rectArea(g.rect));
              if (inter > 0 && (pctBlock > 0.2 || pctGraphic > 0.04)) {
                graphicRegionCollisions.push({
                  page: p,
                  overlapPctOfBlock: Number((100 * pctBlock).toFixed(1)),
                  overlapPctOfGraphic: Number((100 * pctGraphic).toFixed(1)),
                  graphicImages: g.imageCount,
                  graphicVectors: g.vectorCount,
                  blockId: block.id,
                  lineCount: block.lineCount,
                  text: block.text.slice(0, 110),
                });
                // Chart internal label/legend leak: block sits largely inside graphic region
                if (pctBlock >= 0.5 && block.text.length <= 220) {
                  chartLabelLeaks.push({
                    page: p,
                    blockId: block.id,
                    overlapPctOfBlock: Number((100 * pctBlock).toFixed(1)),
                    text: block.text.slice(0, 110),
                  });
                }
                break;
              }
            }

            // 3) Collisions with tables (assetsMap table crops OR pure table rule groups)
            let hitTable = false;
            for (const ta of tabAssets) {
              const inter = overlapArea(block.rect, ta.cropRect);
              if (inter > 0 && inter / bArea > 0.15) {
                tableCollisions.push({
                  page: p,
                  source: ta.key,
                  overlapPctOfBlock: Number(((100 * inter) / bArea).toFixed(1)),
                  blockId: block.id,
                  text: block.text.slice(0, 110),
                });
                hitTable = true;
                break;
              }
            }
            if (!hitTable) {
              for (const rg of pageRules) {
                const inter = overlapArea(block.rect, rg.rect);
                if (inter > 0 && inter / bArea > 0.25) {
                  tableCollisions.push({
                    page: p,
                    source: 'rule-grid',
                    overlapPctOfBlock: Number(((100 * inter) / bArea).toFixed(1)),
                    blockId: block.id,
                    text: block.text.slice(0, 110),
                  });
                  break;
                }
              }
            }

            // 4) Equation covers: actual math/display-equation blocks OR core band of eq-* assets
            const blockWords = block.text.split(/\s+/).filter((w) => /^[A-Za-z]{3,}$/.test(w)).length;
            const hitsEqCore = eqAssets.find((ea) => {
              const core = {
                x: ea.cropRect.x,
                y: ea.cropRect.y + Math.min(0.022, ea.cropRect.height * 0.3),
                width: ea.cropRect.width,
                height: Math.max(0.012, ea.cropRect.height - Math.min(0.044, ea.cropRect.height * 0.6)),
              };
              return overlapArea(block.rect, core) / bArea > 0.35 && blockWords <= 18;
            });
            if (hitsEqCore || looksLikeEquationBlock(block.text)) {
              equationCovers.push({
                page: p,
                source: hitsEqCore ? hitsEqCore.key : 'math-heuristic',
                blockId: block.id,
                text: block.text.slice(0, 110),
              });
            }
          }

          // 5) Column merge / giant block defects
          if (
            uTwo &&
            !block.isHeading &&
            !block.isCaption &&
            block.rect.x < 0.43 &&
            block.rect.x + block.rect.width > 0.57 &&
            !(p === 1 && block.rect.y < 0.35)
          ) {
            crossGutterBlocks.push({
              page: p,
              blockId: block.id,
              width: Number(block.rect.width.toFixed(2)),
              text: block.text.slice(0, 110),
            });
          }
          if (block.rect.height > 0.36) {
            giantBlocks.push({
              page: p,
              blockId: block.id,
              height: Number(block.rect.height.toFixed(2)),
              lineCount: block.lineCount,
              text: block.text.slice(0, 110),
            });
          }
        }

        // 6) Missed body prose lines (outside refRange, graphics, table crops, and captions)
        for (const line of lines) {
          if (!isBodyProseLine(line)) continue;
          if (isInsideRefRange(p, line.rect.y + line.rect.height / 2, refRange)) continue;
          const insideFig = figAssets.some((fa) => overlapArea(line.rect, fa.cropRect) / Math.max(1e-6, rectArea(line.rect)) > 0.3);
          const insideGraphic = pageGraphics.some((g) => overlapArea(line.rect, g.rect) / Math.max(1e-6, rectArea(line.rect)) > 0.3);
          const insideTab = tabAssets.some((ta) => overlapArea(line.rect, ta.cropRect) / Math.max(1e-6, rectArea(line.rect)) > 0.3);
          if (insideFig || insideGraphic || insideTab) continue;
          const covered = blocks.some(
            (b) => overlapArea(line.rect, b.rect) / Math.max(1e-6, rectArea(line.rect)) > 0.3,
          );
          if (!covered) {
            missedBodyLines.push({ page: p, rect: line.rect, text: line.text.trim().slice(0, 110) });
          }
        }

        // 7) Citation & glossary hotspot loss inside translated overlay blocks (exact PdfPageSheet.tsx logic)
        const pageCites = citationsByPage[p] ?? [];
        const pageGloss = glossary.glossaryMentionsByPage[p] ?? [];
        totalCitations += pageCites.length;
        totalGlossaryMentions += pageGloss.length;

        for (const c of pageCites) {
          if (blocks.some((b) => isRectCenterInside(c.rect, b.rect))) {
            citationsInsideBlocks++;
          }
        }
        // Also count citations deduplicated away inside each block (PdfPageSheet.tsx lines 304-311)
        for (const b of blocks) {
          const inBlock = pageCites.filter((c) => isRectCenterInside(c.rect, b.rect));
          const seenKeys = new Set();
          for (const c of inBlock) {
            const k = c.targetKeys.join(',') || c.rawText;
            if (seenKeys.has(k)) citationsDedupDropped++;
            else seenKeys.add(k);
          }
        }
        for (const g of pageGloss) {
          if (blocks.some((b) => isRectCenterInside(g.rect, b.rect))) {
            glossaryLostInsideBlocks++;
          }
        }
      }

      paperReports.push({
        id: entry.id,
        title: entry.title,
        domain: entry.domain,
        arxivId: entry.arxivId,
        path: entry.path,
        bytes: bytes.length,
        pages: numPages,
        layout: {
          expected: entry.expectedLayout,
          utilsTwoColPages,
          utilsOneColPages: numPages - utilsTwoColPages,
          pdfParaTwoColPages,
          falseTwoColPages,
        },
        assets: {
          ...assetsByKind,
          total: Object.keys(assetsMap).length,
          keys: Object.keys(assetsMap),
        },
        blocks: {
          total: totalBlocks,
          avgPerPage: Number((totalBlocks / Math.max(1, numPages)).toFixed(1)),
          headings: headingBlocks,
          captions: captionBlocks,
          inRefSection: refSectionBlocks,
        },
        visualRegions: {
          operatorListGraphicRegions: totalGraphicRegions,
        },
        defects: {
          figAssetCollisionsCount: figAssetCollisions.length,
          graphicRegionCollisionsCount: graphicRegionCollisions.length,
          chartLabelLeaksCount: chartLabelLeaks.length,
          tableCollisionsCount: tableCollisions.length,
          equationCoversCount: equationCovers.length,
          missedCaptionsCount: missedCaptions.length,
          falseCaptionLabelsCount: falseCaptionLabels.length,
          missedBodyLinesCount: missedBodyLines.length,
          crossGutterBlocksCount: crossGutterBlocks.length,
          giantBlocksCount: giantBlocks.length,
          totalCitations,
          citationsDisplacedToTrailingChips: citationsInsideBlocks,
          citationsDedupDropped,
          totalGlossaryMentions,
          glossaryLostInsideBlocks,
        },
        samples: {
          figAssetCollisions: figAssetCollisions.slice(0, 6),
          graphicRegionCollisions: graphicRegionCollisions.slice(0, 8),
          chartLabelLeaks: chartLabelLeaks.slice(0, 8),
          tableCollisions: tableCollisions.slice(0, 8),
          equationCovers: equationCovers.slice(0, 8),
          missedCaptions: missedCaptions.slice(0, 8),
          falseCaptionLabels: falseCaptionLabels.slice(0, 6),
          missedBodyLines: missedBodyLines.slice(0, 6),
          crossGutterBlocks: crossGutterBlocks.slice(0, 6),
          giantBlocks: giantBlocks.slice(0, 6),
        },
      });
    } finally {
      await task.destroy();
    }
  }

  const output = {
    generatedAt: new Date().toISOString(),
    papers: paperReports,
  };
  await writeFile(reportPath, JSON.stringify(output, null, 2) + '\n', 'utf8');

  // Print concise quantitative summary table
  console.log('\n=== IMMERSIVE TRANSLATION BASELINE DIAGNOSTIC (5-PAPER CORPUS) ===\n');
  const header = [
    'Paper',
    'Pages',
    '2Col(u/p)',
    'False2Col',
    'Assets(F/T/E)',
    'OpGraphs',
    'Blocks(Ref)',
    'FigColl(A/G)',
    'ChartLeak',
    'TabColl',
    'EqCov',
    'MissCap',
    'MissBody',
    'CiteDisp/GlossLost',
  ];
  console.log('| ' + header.join(' | ') + ' |');
  console.log('| ' + header.map(() => '---').join(' | ') + ' |');
  for (const r of paperReports) {
    const d = r.defects;
    console.log(
      '| ' +
        [
          r.id,
          r.pages,
          `${r.layout.utilsTwoColPages}/${r.layout.pdfParaTwoColPages}`,
          r.layout.falseTwoColPages.length,
          `${r.assets.figure}/${r.assets.table}/${r.assets.equation}`,
          r.visualRegions.operatorListGraphicRegions,
          `${r.blocks.total}(${r.blocks.inRefSection})`,
          `${d.figAssetCollisionsCount}/${d.graphicRegionCollisionsCount}`,
          d.chartLabelLeaksCount,
          d.tableCollisionsCount,
          d.equationCoversCount,
          d.missedCaptionsCount,
          d.missedBodyLinesCount,
          `${d.citationsDisplacedToTrailingChips}/${d.totalCitations} & ${d.glossaryLostInsideBlocks}/${d.totalGlossaryMentions}`,
        ].join(' | ') +
        ' |',
    );
  }

  console.log('\n=== TOP CONCRETE FAILURE SAMPLES PER PAPER ===');
  for (const r of paperReports) {
    console.log(`\n--- ${r.id} (${r.domain}, ${r.pages}p) ---`);
    if (r.layout.falseTwoColPages.length) {
      console.log(`  [False 2-Col in pdfParagraphs]: pages ${r.layout.falseTwoColPages.join(', ')}`);
    }
    for (const [label, list] of [
      ['Graphic/Figure Collisions', r.samples.graphicRegionCollisions.slice(0, 3)],
      ['Chart Label Leaks', r.samples.chartLabelLeaks.slice(0, 3)],
      ['Table Collisions', r.samples.tableCollisions.slice(0, 3)],
      ['Equation Covers', r.samples.equationCovers.slice(0, 3)],
      ['Missed/Uncaptioned Figs/Tabs', r.samples.missedCaptions.slice(0, 4)],
      ['Cross-Gutter / Giant Blocks', [...r.samples.crossGutterBlocks.slice(0, 2), ...r.samples.giantBlocks.slice(0, 2)]],
      ['Missed Body Lines', r.samples.missedBodyLines.slice(0, 2)],
    ]) {
      if (!list.length) continue;
      console.log(`  [${label}]:`);
      for (const item of list) {
        console.log(`    p${item.page}: ${JSON.stringify(item)}`);
      }
    }
  }
  console.log(`\nFull JSON report written to ${reportPath}`);
} finally {
  await vite.close();
}
