import { inflateSync } from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Zero-dependency PNG decoder (8-bit RGB, RGBA, Gray, Gray+Alpha, non-interlaced).
 * Handles all screenshots returned by Chromium/Edge CDP `Page.captureScreenshot`.
 */
export function decodePng(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];

  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    if (type === 'IHDR') {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0) throw new Error('PNG missing valid IHDR');
  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
  if (interlace !== 0) throw new Error('Interlaced PNGs are not supported');

  let bpp;
  if (colorType === 6) bpp = 4; // RGBA
  else if (colorType === 2) bpp = 3; // RGB
  else if (colorType === 4) bpp = 2; // Gray+Alpha
  else if (colorType === 0) bpp = 1; // Gray
  else throw new Error(`Unsupported PNG colorType: ${colorType}`);

  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const expectedLen = (stride + 1) * height;
  if (raw.length < expectedLen) {
    throw new Error(`Truncated PNG IDAT stream (got ${raw.length}, expected ${expectedLen})`);
  }

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const val = raw[srcRow + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[prevRow + x] : 0;
      const c = x >= bpp && y > 0 ? recon[prevRow + x - bpp] : 0;

      let out;
      if (filter === 0) out = val;
      else if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unknown PNG filter type: ${filter}`);
      recon[dstRow + x] = out;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: recon };
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    if (colorType === 2) {
      const s = i * 3;
      rgba[p] = recon[s];
      rgba[p + 1] = recon[s + 1];
      rgba[p + 2] = recon[s + 2];
      rgba[p + 3] = 255;
    } else if (colorType === 4) {
      const s = i * 2;
      rgba[p] = recon[s];
      rgba[p + 1] = recon[s];
      rgba[p + 2] = recon[s];
      rgba[p + 3] = recon[s + 1];
    } else {
      const g = recon[i];
      rgba[p] = g;
      rgba[p + 1] = g;
      rgba[p + 2] = g;
      rgba[p + 3] = 255;
    }
  }
  return { width, height, rgba };
}

/**
 * Compute exact pixel-level ChartPixelMAE (%) between two same-page PNG images
 * restricted to the union of normalized protected regions [0..1].
 * Returns { maePct, changedPixelPct, totalPixels }.
 */
export function computeRegionPixelMae(pngOff, pngOverlay, normalizedRegions) {
  if (!normalizedRegions || normalizedRegions.length === 0) {
    return { maePct: 0, changedPixelPct: 0, totalPixels: 0 };
  }
  const w = Math.min(pngOff.width, pngOverlay.width);
  const h = Math.min(pngOff.height, pngOverlay.height);
  if (w <= 0 || h <= 0) {
    return { maePct: 0, changedPixelPct: 0, totalPixels: 0 };
  }

  // Deduplicate overlapping region pixels via compact Uint8Array mask
  const mask = new Uint8Array(w * h);
  for (const r of normalizedRegions) {
    // Inset by 1px to avoid 1px subpixel anti-aliasing on exact zone border
    const x0 = Math.max(0, Math.min(w - 1, Math.ceil(r.x * w) + 1));
    const y0 = Math.max(0, Math.min(h - 1, Math.ceil(r.y * h) + 1));
    const x1 = Math.max(x0, Math.min(w, Math.floor((r.x + r.width) * w) - 1));
    const y1 = Math.max(y0, Math.min(h, Math.floor((r.y + r.height) * h) - 1));
    for (let y = y0; y < y1; y++) {
      const row = y * w;
      for (let x = x0; x < x1; x++) {
        mask[row + x] = 1;
      }
    }
  }

  let totalPixels = 0;
  let absDiffSum = 0;
  let changedPixels = 0;

  for (let y = 0; y < h; y++) {
    const rowMask = y * w;
    const rowOff = y * pngOff.width;
    const rowOv = y * pngOverlay.width;
    for (let x = 0; x < w; x++) {
      if (!mask[rowMask + x]) continue;
      totalPixels++;
      const o1 = (rowOff + x) * 4;
      const o2 = (rowOv + x) * 4;
      const dr = Math.abs(pngOff.rgba[o1] - pngOverlay.rgba[o2]);
      const dg = Math.abs(pngOff.rgba[o1 + 1] - pngOverlay.rgba[o2 + 1]);
      const db = Math.abs(pngOff.rgba[o1 + 2] - pngOverlay.rgba[o2 + 2]);
      absDiffSum += dr + dg + db;
      if (dr > 2 || dg > 2 || db > 2) changedPixels++;
    }
  }

  if (totalPixels === 0) {
    return { maePct: 0, changedPixelPct: 0, totalPixels: 0 };
  }

  const maePct = (absDiffSum / (totalPixels * 3 * 255)) * 100;
  const changedPixelPct = (changedPixels / totalPixels) * 100;
  return {
    maePct: Math.round(maePct * 10000) / 10000,
    changedPixelPct: Math.round(changedPixelPct * 1000) / 1000,
    totalPixels,
  };
}

/**
 * Sample median RGB of bare page background from top-left / top-right corner margin pixels.
 */
export function sampleCornerBackgroundRgb(png) {
  const pts = [
    [Math.min(png.width - 1, 6), Math.min(png.height - 1, 6)],
    [Math.max(0, png.width - 7), Math.min(png.height - 1, 6)],
    [Math.min(png.width - 1, 6), Math.max(0, png.height - 7)],
    [Math.max(0, png.width - 7), Math.max(0, png.height - 7)],
  ];
  const rs = [];
  const gs = [];
  const bs = [];
  for (const [x, y] of pts) {
    const off = (y * png.width + x) * 4;
    rs.push(png.rgba[off]);
    gs.push(png.rgba[off + 1]);
    bs.push(png.rgba[off + 2]);
  }
  const med = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    return Math.round((s[1] + s[2]) / 2);
  };
  return [med(rs), med(gs), med(bs)];
}
