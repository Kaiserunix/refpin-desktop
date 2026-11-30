import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as pdfjs from 'pdfjs-dist';
import { createServer } from 'vite';
import { resolveCorpusPdfPath } from '../eval/immersive/corpusPaths.mjs';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const corpusDir = join(rootDir, 'eval', 'immersive-corpus');
const evalOutDir = join(rootDir, 'eval', 'immersive');
const manifestPath = join(corpusDir, 'manifest.json');
const goldenPath = join(corpusDir, 'golden-zones.json');
const defaultProofSummaryPath = join(evalOutDir, 'proofs', 'proof-summary.json');

const pdfjsDir = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const OPS = pdfjs.OPS;

const { values: cli } = parseArgs({
  options: {
    paper: { type: 'string' },
    stress: { type: 'string', default: '1.25' },
    proof: { type: 'string', default: defaultProofSummaryPath },
    ruby: { type: 'string', default: 'smart' },
    strict: { type: 'boolean', default: false },
  },
});

const stressFactor = Number.isFinite(Number(cli.stress)) && Number(cli.stress) > 0 ? Number(cli.stress) : 1.25;
if (cli.ruby && !['smart', 'underline', 'all', 'off'].includes(cli.ruby)) {
  throw new Error(`Invalid --ruby "${cli.ruby}". Expected smart, underline, all, or off.`);
}
const rubyMode =
  cli.ruby === 'underline' || cli.ruby === 'all' || cli.ruby === 'off' ? cli.ruby : 'smart';

// ---------- Independent PDF.js operator-list graphics extractor (zero circularity) ----------

function isNearWhiteColor(args) {
  if (!args || args.length === 0) return false;
  if (typeof args[0] === 'string') {
    const hex = args[0].trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(hex)) {
      return (
        parseInt(hex.slice(1, 3), 16) >= 245 &&
        parseInt(hex.slice(3, 5), 16) >= 245 &&
        parseInt(hex.slice(5, 7), 16) >= 245
      );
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
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

function rectsOverlap(a, b, padX = 0, padY = 0) {
  return (
    a.x - padX <= b.x + b.width &&
    a.x + a.width + padX >= b.x &&
    a.y - padY <= b.y + b.height &&
    a.y + a.height + padY >= b.y
  );
}

function unionRect(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const right = Math.max(a.x + a.width, b.x + b.width);
  const bottom = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: right - x, height: bottom - y };
}

function overlapArea(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function rectArea(r) {
  return Math.max(0, r.width) * Math.max(0, r.height);
}

function isLineRule(r) {
  return (r.height <= 0.005 && r.width >= 0.06) || (r.width <= 0.005 && r.height >= 0.04);
}

function isPageEdgeDecoration(r) {
  if (r.height <= 0.006 && (r.y < 0.075 || r.y > 0.92)) return true;
  if (r.width > 0.92 && r.height > 0.92) return true;
  return false;
}

function intersectNormRect(a, b) {
  if (!a) return b;
  if (!b) return a;
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Independent PDF.js operator-list extractor with tile-first raster clustering
 * (w,h > 0.002 before threshold, gap <= 0.008), OPS.clip intersection, + segment-weighted vector clusters.
 */
async function extractIndependentPageGraphics(page) {
  const viewport = page.getViewport({ scale: 1 });
  const ops = await page.getOperatorList();
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  let clipRect = null;
  let fillWhite = false;
  let strokeWhite = false;
  let pendingPathBbox = null;
  let pendingSegs = 0;

  const rawRasters = [];
  const vectorPaths = [];
  const inkRects = [];

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];

    if (fn === OPS.save) {
      stack.push([ctm.slice(), clipRect, fillWhite, strokeWhite]);
    } else if (fn === OPS.restore) {
      const prev = stack.pop();
      if (prev) [ctm, clipRect, fillWhite, strokeWhite] = prev;
    } else if (fn === OPS.transform && Array.isArray(args) && args.length === 6) {
      ctm = pdfjs.Util.transform(ctm, args);
    } else if (fn === OPS.paintFormXObjectBegin) {
      stack.push([ctm.slice(), clipRect, fillWhite, strokeWhite]);
      if (Array.isArray(args?.[0]) && args[0].length === 6) {
        ctm = pdfjs.Util.transform(ctm, args[0]);
      }
    } else if (fn === OPS.paintFormXObjectEnd) {
      const prev = stack.pop();
      if (prev) [ctm, clipRect, fillWhite, strokeWhite] = prev;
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
      pendingSegs = Math.max(1, Math.floor((args?.[1]?.length ?? 2) / 4));
    } else if (fn === OPS.clip || fn === OPS.eoClip) {
      if (pendingPathBbox) {
        const nextClip = transformBboxToNorm(pendingPathBbox, ctm, viewport);
        if (nextClip && nextClip.width > 0 && nextClip.height > 0) {
          clipRect = intersectNormRect(clipRect, nextClip);
        }
      }
    } else if (fn === OPS.endPath) {
      pendingPathBbox = null;
      pendingSegs = 0;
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
        const visible = isStroke ? !strokeWhite : isFill ? !fillWhite : !fillWhite || !strokeWhite;
        if (visible) {
          const rawRect = transformBboxToNorm(pendingPathBbox, ctm, viewport);
          const rect = rawRect ? intersectNormRect(clipRect, rawRect) : null;
          if (rect && (rect.width > 0.001 || rect.height > 0.001) && !(rect.width > 0.9 && rect.height > 0.9)) {
            inkRects.push(rect);
            if (!isPageEdgeDecoration(rect)) {
              vectorPaths.push({ rect, segs: pendingSegs });
            }
          }
        }
        pendingPathBbox = null;
        pendingSegs = 0;
      }
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject ||
      fn === OPS.paintImageXObjectRepeat
    ) {
      const rawRect = transformBboxToNorm([0, 0, 1, 1], ctm, viewport);
      const rect = rawRect ? intersectNormRect(clipRect, rawRect) : null;
      // Tile-first: accept strips w,h > 0.002 BEFORE size threshold (captures LIGO 65 spectrogram tiles!)
      if (rect && rect.width > 0.002 && rect.height > 0.002 && !(rect.width > 0.92 && rect.height > 0.92)) {
        rawRasters.push(rect);
        inkRects.push(rect);
      }
    }
  }

  // Step 1: Tile-first raster clustering
  const rasterClusters = rawRasters.map((r) => ({ rect: r, count: 1 }));
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < rasterClusters.length; i++) {
      for (let j = i + 1; j < rasterClusters.length; j++) {
        if (rectsOverlap(rasterClusters[i].rect, rasterClusters[j].rect, 0.008, 0.008)) {
          rasterClusters[i].rect = unionRect(rasterClusters[i].rect, rasterClusters[j].rect);
          rasterClusters[i].count += rasterClusters[j].count;
          rasterClusters.splice(j, 1);
          merged = true;
          j--;
        }
      }
    }
  }
  const mergedImages = rasterClusters
    .filter((c) => c.rect.width >= 0.045 && c.rect.height >= 0.03)
    .map((c) => c.rect);

  // Step 2: Combine merged images + vector paths + rules
  const primitives = [
    ...mergedImages.map((r) => ({ rect: r, kind: 'image', segs: 10 })),
    ...vectorPaths
      .filter((v) => !(v.rect.width < 0.035 && v.rect.height < 0.006))
      .map((v) => ({ rect: v.rect, kind: isLineRule(v.rect) ? 'rule' : 'vector', segs: v.segs })),
  ];

  const clusters = primitives.map((p) => ({
    rect: p.rect,
    imageCount: p.kind === 'image' ? 1 : 0,
    vectorCount: p.kind === 'vector' ? 1 : 0,
    vectorSegs: p.kind === 'vector' ? p.segs : 0,
    ruleCount: p.kind === 'rule' ? 1 : 0,
  }));

  merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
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
          clusters[i].vectorSegs += clusters[j].vectorSegs;
          clusters[i].ruleCount += clusters[j].ruleCount;
          clusters.splice(j, 1);
          merged = true;
          j--;
        }
      }
    }
  }

  const graphicRegions = clusters.filter((c) => {
    const area = rectArea(c.rect);
    if (c.imageCount >= 1 && c.rect.width >= 0.05 && c.rect.height >= 0.035) return true;
    const isMostlyRules = c.ruleCount >= 2 && c.vectorCount <= Math.max(6, c.ruleCount * 1.5) && c.vectorSegs < 30;
    if (isMostlyRules) return false;
    if ((c.vectorCount >= 10 || c.vectorSegs >= 35) && c.rect.width >= 0.08 && c.rect.height >= 0.045 && area >= 0.006) {
      return true;
    }
    return false;
  });

  const ruleGroups = clusters.filter((c) => {
    if (c.imageCount > 0) return false;
    const isMostlyRules = c.ruleCount >= 2 && c.vectorCount <= Math.max(6, c.ruleCount * 1.5) && c.vectorSegs < 30;
    return isMostlyRules && c.rect.width >= 0.18 && c.rect.height >= 0.02;
  });

  return {
    pageWidth: viewport.width,
    pageHeight: viewport.height,
    inkRects,
    graphicRegions,
    ruleGroups,
  };
}

// ---------- Synthetic ink canvas shim so assetExtractor.ts runs in Node ----------

function installInkCanvasShim() {
  // The headless reader has no saved user preferences or browser storage file.
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined });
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
                  for (const line of lines) paintRect(line.rect, 2);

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

// ---------- Independent broad caption & body prose detectors ----------

const BROAD_CAPTION_RE =
  /^(?:FIG(?:URE)?\.?|Fig(?:ure)?\.?|TABLE|Tab(?:le)?\.?)\s*(?:(\d+(?:[.\-–]\d+)?[a-zA-Z]?)|([IVXLCDM]+))\s*([.:—–-]|$)/;
const PROSE_AFTER_BROAD_RE =
  /^(?:shows?|illustrates?|presents?|depicts?|summarizes?|reports?|lists?|gives?|compares?|demonstrates?|maps?|measures?|is|are|were|was|can|will|and|in|of|to|that|which)\b/i;

function detectBroadCaption(lineText) {
  const t = lineText.trim();
  const m = t.match(BROAD_CAPTION_RE);
  if (!m) return null;
  const rest = t.slice(m[0].length).trim();
  if (/^\)/.test(rest)) return null;
  if (PROSE_AFTER_BROAD_RE.test(rest)) return null;
  if (!m[3] && rest.length < 10) return null;
  if (m[2] && !m[3]) return null;
  const kind = /^fig/i.test(t) ? 'figure' : 'table';
  const num = (m[1] || m[2]).toUpperCase();
  return { kind, key: `${kind === 'figure' ? 'fig' : 'tab'}-${num.toLowerCase()}`, raw: t };
}

function isBodyProseLine(line) {
  const t = line.text.trim();
  if (line.rect.y < 0.06 || line.rect.y > 0.94) return false;
  if (line.rect.width < 0.14) return false;
  if (/^(?:arXiv:|https?:|doi:|©|Copyright|Preprint|Published|PRL\s+\d|week ending|PHYSICAL REVIEW)/i.test(t)) {
    return false;
  }
  const words = t.split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z'-]{1,}$/.test(w));
  if (words.length < 3) return false;
  const nonSpace = t.replace(/\s+/g, '');
  const letters = (nonSpace.match(/[A-Za-z]/g) || []).length;
  return letters / Math.max(1, nonSpace.length) >= 0.65;
}

// ---------- Static Theme CSS & True-Color Figure Blit Audit (for M6 estimation) ----------

function parseRgbFromCssVar(blockCss, varName) {
  const m = blockCss.match(new RegExp(`${varName}\\s*:\\s*([^;]+);`));
  if (!m) return null;
  const raw = m[1].trim();
  const hex = raw.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    return [
      parseInt(hex[1].slice(0, 2), 16),
      parseInt(hex[1].slice(2, 4), 16),
      parseInt(hex[1].slice(4, 6), 16),
    ];
  }
  const nums = raw.match(/(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)\s*[\s,]\s*(\d+(?:\.\d+)?)/);
  if (nums) return [Number(nums[1]), Number(nums[2]), Number(nums[3])];
  return null;
}

/**
 * Simulate standard CSS filter chain on pure white [255, 255, 255] PDF paper.
 */
function simulateCssFilterOnWhite(filterExpr) {
  let [r, g, b] = [255, 255, 255];
  if (!filterExpr || filterExpr === 'none') return [r, g, b];
  const ops = filterExpr.matchAll(/(invert|sepia|brightness|contrast|hue-rotate)\(([^)]+)\)/gi);
  for (const [, fnRaw, argRaw] of ops) {
    const fn = fnRaw.toLowerCase();
    const val = parseFloat(argRaw);
    if (!Number.isFinite(val)) continue;
    if (fn === 'invert') {
      const a = Math.max(0, Math.min(1, argRaw.includes('%') ? val / 100 : val));
      r = r * (1 - a) + (255 - r) * a;
      g = g * (1 - a) + (255 - g) * a;
      b = b * (1 - a) + (255 - b) * a;
    } else if (fn === 'sepia') {
      const a = Math.max(0, Math.min(1, argRaw.includes('%') ? val / 100 : val));
      const nr = r * (0.393 + 0.607 * (1 - a)) + g * (0.769 - 0.769 * (1 - a)) + b * (0.189 - 0.189 * (1 - a));
      const ng = r * (0.349 - 0.349 * (1 - a)) + g * (0.686 + 0.314 * (1 - a)) + b * (0.168 - 0.168 * (1 - a));
      const nb = r * (0.272 - 0.272 * (1 - a)) + g * (0.534 - 0.534 * (1 - a)) + b * (0.131 + 0.869 * (1 - a));
      [r, g, b] = [Math.min(255, nr), Math.min(255, ng), Math.min(255, nb)];
    } else if (fn === 'brightness') {
      const a = argRaw.includes('%') ? val / 100 : val;
      r *= a;
      g *= a;
      b *= a;
    } else if (fn === 'contrast') {
      const a = argRaw.includes('%') ? val / 100 : val;
      r = (r - 127.5) * a + 127.5;
      g = (g - 127.5) * a + 127.5;
      b = (b - 127.5) * a + 127.5;
    }
    // Note: hue-rotate on neutral gray (r===g===b) is an identity transform
  }
  return [
    Math.max(0, Math.min(255, Math.round(r))),
    Math.max(0, Math.min(255, Math.round(g))),
    Math.max(0, Math.min(255, Math.round(b))),
  ];
}

async function auditStaticTheme(srgbDeltaE, wcagContrastRatio) {
  const css = await readFile(join(rootDir, 'src', 'index.css'), 'utf8');
  const pageSheet = await readFile(join(rootDir, 'src', 'features', 'reader', 'PdfPageSheet.tsx'), 'utf8');

  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  const sepiaMatch = css.match(/:root\[data-theme=['"]sepia['"]\]\s*\{([\s\S]*?)\}/);
  const darkMatch = css.match(/:root\[data-theme=['"]dark['"]\]\s*\{([\s\S]*?)\}/);

  const hasCalibratedSurfaceVar = /--pdf-page-surface\s*:/.test(css);
  const hasKeepFigureColorBlit =
    /keepFigureColor/.test(pageSheet) && /drawImage\s*\(/.test(pageSheet);

  let maxSeamDeltaE = 0;
  let minWcagContrast = 21;

  for (const block of [rootMatch?.[1] ?? '', sepiaMatch?.[1] ?? '', darkMatch?.[1] ?? '']) {
    const filterMatch = block.match(/--pdf-filter\s*:\s*([^;]+);/);
    const filterExpr = filterMatch ? filterMatch[1].trim() : 'none';
    const paperPostFilter = simulateCssFilterOnWhite(filterExpr);
    const surfaceRgb =
      parseRgbFromCssVar(block, '--pdf-page-surface') ??
      parseRgbFromCssVar(block, '--paper-card-rgb') ??
      [255, 255, 255];
    const inkRgb = parseRgbFromCssVar(block, '--paper-ink-rgb') ?? [28, 25, 23];

    const de = srgbDeltaE(surfaceRgb, paperPostFilter);
    const contrast = wcagContrastRatio(inkRgb, surfaceRgb);
    if (de > maxSeamDeltaE) maxSeamDeltaE = de;
    if (contrast < minWcagContrast) minWcagContrast = contrast;
  }

  return {
    hasCalibratedSurfaceVar,
    hasKeepFigureColorBlit,
    maxSeamDeltaE,
    minWcagContrast,
  };
}

function getGitHeadShort() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: rootDir, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

// ---------- Main 5-Paper Scoring Runner ----------

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const goldenFile = JSON.parse(await readFile(goldenPath, 'utf8'));

let proofByPaper = {};
if (cli.proof && existsSync(cli.proof)) {
  try {
    const proofJson = JSON.parse(await readFile(cli.proof, 'utf8'));
    if (proofJson && typeof proofJson === 'object' && proofJson.papers) {
      proofByPaper = proofJson.papers;
      if (proofJson.rubyMode) {
        for (const pSummary of Object.values(proofByPaper)) {
          if (pSummary && typeof pSummary === 'object' && !pSummary.rubyMode) {
            pSummary.rubyMode = proofJson.rubyMode;
          }
        }
      }
    }
  } catch {
    // Ignore unreadable proof JSON
  }
}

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
  const layoutZonesMod = await vite.ssrLoadModule('/src/engine/layoutZones.ts');
  const { extractPdfPageBlocks } = await vite.ssrLoadModule('/src/engine/pdfParagraphs.ts');
  const tokensMod = await vite.ssrLoadModule('/src/services/translationTokens.ts');
  const translatorMod = await vite.ssrLoadModule('/src/services/desktopTranslator.ts');
  const scoringMod = await vite.ssrLoadModule('/eval/immersive/scoring.ts');

  let annotateRubySegments = null;
  try {
    const termRubyMod = await vite.ssrLoadModule('/src/services/termRuby.ts');
    if (typeof termRubyMod?.annotateRubySegments === 'function') {
      annotateRubySegments = termRubyMod.annotateRubySegments;
    }
  } catch {
    annotateRubySegments = null;
  }

  const {
    scorePaper,
    summarizeCorpusScores,
    formatMarkdownScorecard,
    deterministicTranslateText,
    srgbDeltaE,
    wcagContrastRatio,
    isCenterInside,
  } = scoringMod;

  pdfjs.GlobalWorkerOptions.workerSrc = import.meta.resolve('pdfjs-dist/build/pdf.worker.mjs');

  const staticThemeAudit = await auditStaticTheme(srgbDeltaE, wcagContrastRatio);

  // Check if W3's real deterministic_eval translator is wired up in desktopTranslator.ts
  let supportsEngineDeterministicEval = false;
  try {
    const probeOut = await translatorMod.translateBatchViaLlm(['Test sentence 1.0.'], {
      providerKind: 'deterministic_eval',
      apiBaseUrl: 'http://127.0.0.1/eval',
      apiKey: '',
      model: 'deterministic-eval-v1',
      targetLang: 'zh-CN',
      concurrency: 1,
      useGlossaryPrompt: true,
      stressFactor: 1.08,
    });
    supportsEngineDeterministicEval = Array.isArray(probeOut) && typeof probeOut[0] === 'string' && probeOut[0].length > 0;
  } catch {
    supportsEngineDeterministicEval = false;
  }

  const targetEntries = cli.paper
    ? manifest.papers.filter((p) => p.id === cli.paper)
    : manifest.papers;
  if (targetEntries.length === 0) {
    throw new Error(`Unknown --paper "${cli.paper}". Valid ids: ${manifest.papers.map((p) => p.id).join(', ')}`);
  }

  const paperReports = [];

  for (const entry of targetEntries) {
    const absPath = resolveCorpusPdfPath(entry, rootDir);
    const bytes = await readFile(absPath);
    if (!bytes.subarray(0, 1024).includes('%PDF-')) {
      throw new Error(`${entry.id}: missing %PDF- header at ${absPath}`);
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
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
      const layoutZonesByPage = {};

      let docPrior = null;
      if (typeof layoutZonesMod.ensureDocLayoutPrior === 'function') {
        try {
          docPrior = await layoutZonesMod.ensureDocLayoutPrior(doc);
        } catch {
          docPrior = null;
        }
      }

      for (let p = 1; p <= numPages; p++) {
        const page = await doc.getPage(p);
        linesByPage[p] = await extractPageLines(page, p);
        graphicsByPage[p] = await extractIndependentPageGraphics(page);
      }

      const { referencesMap, refRange } = parseReferences(linesByPage);
      const citationsByPage = await detectCitations(doc, linesByPage, { refRange, referencesMap });
      const glossary = parseGlossary(linesByPage, { refRange, citationsByPage });

      const proxyDoc = createInkRenderDocProxy(doc, graphicsByPage, linesByPage);
      const assetsMap = await extractAssets(proxyDoc, linesByPage, { refRange });
      resetAssetCache(proxyDoc);

      const assetsByPage = {};
      for (const asset of Object.values(assetsMap)) {
        (assetsByPage[asset.pageNumber] ||= []).push(asset);
      }

      const expectedTwoColDoc =
        goldenFile.papers?.[entry.id]?.expectedTwoCol ??
        /2-column/i.test(entry.expectedLayout || '');
      const docIsTwoCol = docPrior?.isTwoCol ?? expectedTwoColDoc;

      for (let p = 1; p <= numPages; p++) {
        if (typeof layoutZonesMod.detectPageLayoutZones === 'function') {
          const page = await doc.getPage(p);
          layoutZonesByPage[p] = await layoutZonesMod.detectPageLayoutZones(page, linesByPage[p], {
            docIsTwoCol,
            assets: assetsByPage[p] ?? [],
            refRange,
          });
        }
      }

      const goldenPaper = goldenFile.papers?.[entry.id];
      const pageInputs = [];
      const seenBroadCaptions = new Set();

      for (let p = 1; p <= numPages; p++) {
        const lines = linesByPage[p] ?? [];
        const gfx = graphicsByPage[p];
        const pageAssets = assetsByPage[p] ?? [];
        const pageCitations = citationsByPage[p] ?? [];
        const pageGlossary = glossary.glossaryMentionsByPage[p] ?? [];
        const goldenPage = goldenPaper?.pages?.[String(p)] ?? null;

        const rawBlocks = await extractPdfPageBlocks(doc, p, undefined, {
          docIsTwoCol,
          refRange,
          layoutZones: layoutZonesByPage[p],
          zonesByPage: layoutZonesByPage,
          lines,
          assetsMap,
        });

        // Tokenize + deterministic translate (1.08x normal & stressFactor verbose stress) + restore segments
        const tokenizedList = rawBlocks.map((block) => {
          const inCites = pageCitations.filter((c) => isCenterInside(c.rect, block.rect));
          const inGloss = pageGlossary.filter((g) => isCenterInside(g.rect, block.rect));
          const tok = tokensMod.tokenizeBlockText(block.text, inCites, inGloss);
          return { block, inCites, inGloss, tok };
        });

        let normalTranslations;
        let stressTranslations;
        if (supportsEngineDeterministicEval && tokenizedList.length > 0) {
          const texts = tokenizedList.map((x) => x.tok.tokenizedText);
          const sourceTexts = tokenizedList.map((x) => x.block.text);
          normalTranslations = await translatorMod.translateBatchViaLlm(
            texts,
            {
              providerKind: 'deterministic_eval',
              apiBaseUrl: 'http://127.0.0.1/eval',
              apiKey: '',
              model: 'deterministic-eval-v1',
              targetLang: 'zh-CN',
              concurrency: 1,
              useGlossaryPrompt: true,
              rubyTermMode: rubyMode,
              stressFactor: 1.08,
            },
            { sourceTexts },
          );
          stressTranslations = await translatorMod.translateBatchViaLlm(
            texts,
            {
              providerKind: 'deterministic_eval',
              apiBaseUrl: 'http://127.0.0.1/eval',
              apiKey: '',
              model: 'deterministic-eval-v1',
              targetLang: 'zh-CN',
              concurrency: 1,
              useGlossaryPrompt: true,
              rubyTermMode: rubyMode,
              stressFactor,
            },
            { sourceTexts },
          );
        } else {
          normalTranslations = tokenizedList.map((x) =>
            deterministicTranslateText(x.tok.tokenizedText, 1.08),
          );
          stressTranslations = tokenizedList.map((x) =>
            deterministicTranslateText(x.tok.tokenizedText, stressFactor),
          );
        }

        const blocks = tokenizedList.map((item, idx) => {
          const restored = tokensMod.restoreTranslatedSegments(
            normalTranslations[idx],
            item.tok,
            glossary.glossaryMap,
          );
          const translatedText = restored.text || normalTranslations[idx];
          const baseSegments =
            Array.isArray(restored.segments) && restored.segments.length > 0
              ? restored.segments
              : [{ kind: 'text', text: translatedText }];
          const alreadyHasRuby = baseSegments.some((s) => s.kind === 'ruby');
          const annotatedSegments =
            annotateRubySegments && rubyMode !== 'off' && !alreadyHasRuby
              ? annotateRubySegments(baseSegments, {
                  mode: rubyMode,
                  glossaryMap: glossary.glossaryMap,
                  sourceText: item.block.text,
                  isHeading: item.block.isHeading,
                })
              : baseSegments;
          const hasInteractiveAnchoring =
            item.tok.tokenizedText !== item.block.text ||
            annotatedSegments.some((s) => s.kind !== 'text');
          return {
            ...item.block,
            translated: translatedText,
            segments: hasInteractiveAnchoring ? annotatedSegments : undefined,
          };
        });

        // Build non-circular figureZones & structZones
        const tabAssets = pageAssets.filter((a) => a.kind === 'table');
        const eqAssets = pageAssets.filter((a) => a.kind === 'equation');

        const nonTableOpGraphics = gfx.graphicRegions
          .filter(
            (g) =>
              !tabAssets.some(
                (ta) => overlapArea(g.rect, ta.cropRect) / Math.max(1e-6, rectArea(g.rect)) > 0.4,
              ),
          )
          .map((g) => g.rect);

        let figureZones;
        let structZones;
        let captionTargets = [];
        let excludedProseGuards = [];
        let forbiddenLabelLeaks = [];

        if (goldenPage) {
          const goldenFigRects = [
            ...goldenPage.figures.map((z) => z.rect),
            ...goldenPage.charts.map((z) => z.rect),
          ];
          const goldenStructRects = [
            ...goldenPage.tables.map((z) => z.rect),
            ...goldenPage.equations.map((z) => z.rect),
          ];
          const guardRects = [
            ...goldenPage.captions.map((c) => c.rect),
            ...goldenPage.excludedProseGuards.map((g) => g.rect),
          ];
          // Union golden zones with any independent opList regions that do not invade captions/prose guards/tables
          const extraOpFigs = nonTableOpGraphics.filter(
            (r) =>
              !goldenStructRects.some((s) => overlapArea(r, s) / Math.max(1e-6, rectArea(r)) > 0.35) &&
              !guardRects.some((g) => overlapArea(r, g) / Math.max(1e-6, rectArea(r)) > 0.35),
          );
          figureZones = [...goldenFigRects, ...extraOpFigs];
          structZones = [...goldenStructRects];
          captionTargets = goldenPage.captions.map((c) => ({
            key: c.assetKey || c.id,
            rect: c.rect,
            text: c.label,
          }));
          excludedProseGuards = goldenPage.excludedProseGuards;
          forbiddenLabelLeaks = goldenPage.forbiddenLabelLeaks ?? [];
        } else {
          figureZones = nonTableOpGraphics;
          const ruleRects = gfx.ruleGroups.map((r) => r.rect);
          const assetStructRects = [
            ...tabAssets.map((t) => t.cropRect),
            ...eqAssets.map((e) => ({
              x: e.cropRect.x,
              y: e.cropRect.y + Math.min(0.02, e.cropRect.height * 0.25),
              width: e.cropRect.width,
              height: Math.max(0.012, e.cropRect.height - Math.min(0.04, e.cropRect.height * 0.5)),
            })),
          ];
          structZones = [...ruleRects, ...assetStructRects];

          for (const line of lines) {
            if (isInsideRefRange(p, line.rect.y + line.rect.height / 2, refRange)) continue;
            const broad = detectBroadCaption(line.text);
            if (broad && !seenBroadCaptions.has(broad.key)) {
              seenBroadCaptions.add(broad.key);
              captionTargets.push({ key: broad.key, rect: line.rect, text: broad.raw });
            }
          }
        }

        // Body prose lines outside refRange, figureZones, structZones, and captionTargets
        const bodyProseLines = [];
        for (const line of lines) {
          if (!isBodyProseLine(line)) continue;
          const cy = line.rect.y + line.rect.height / 2;
          if (isInsideRefRange(p, cy, refRange)) continue;
          if (goldenPage?.refStartY && cy >= goldenPage.refStartY) continue;
          const lArea = Math.max(1e-6, rectArea(line.rect));
          const inFig = figureZones.some((z) => overlapArea(line.rect, z) / lArea > 0.3);
          const inStruct = structZones.some((z) => overlapArea(line.rect, z) / lArea > 0.3);
          const inCap = captionTargets.some((c) => overlapArea(line.rect, c.rect) / lArea > 0.3);
          if (inFig || inStruct || inCap) continue;
          bodyProseLines.push({ rect: line.rect, text: line.text });
        }

        const isTwoColExpected =
          goldenPage ? goldenPage.isTwoCol : expectedTwoColDoc && isTwoColumnPage(lines);

        pageInputs.push({
          pageNumber: p,
          pageWidth: gfx.pageWidth,
          pageHeight: gfx.pageHeight,
          isTwoColExpected,
          isTwoColPredicted: layoutZonesByPage[p]?.isTwoCol,
          blocks,
          figureZones,
          structZones,
          captionTargets,
          bodyProseLines,
          excludedProseGuards,
          forbiddenLabelLeaks,
          citations: pageCitations,
          glossaryMentions: pageGlossary,
          refRange,
          goldenRefStartY: goldenPage?.refStartY,
          stressTranslatedTexts: stressTranslations,
          hasAutoFit: blocks.some((b) => Boolean(b.safeSlotRect)),
          isShowcasePage: Boolean(goldenPage),
        });
      }

      const paperScore = scorePaper({
        paperId: entry.id,
        title: entry.title,
        domain: entry.domain,
        pages: pageInputs,
        proofSummary: proofByPaper[entry.id] ?? null,
        staticThemeAudit,
      });

      paperReports.push(paperScore);
    } finally {
      await task.destroy();
    }
  }

  const summary = summarizeCorpusScores(paperReports);
  const md = formatMarkdownScorecard(summary);

  await mkdir(evalOutDir, { recursive: true });
  const reportPayload = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    gitCommit: getGitHeadShort(),
    stressFactor,
    rubyMode,
    rubyAnnotatorActive: Boolean(annotateRubySegments),
    engineDeterministicEvalActive: supportsEngineDeterministicEval,
    staticThemeAudit,
    summary,
  };

  await writeFile(join(evalOutDir, 'report.json'), JSON.stringify(reportPayload, null, 2) + '\n', 'utf8');
  console.log(md);

  if (cli.strict && !summary.gates.allPassed) {
    process.exitCode = 1;
  }
} finally {
  await vite.close();
}
