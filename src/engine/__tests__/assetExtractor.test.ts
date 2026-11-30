import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractAssets, recropPageRegion } from '../assetExtractor';
import { parseCaptionLabel } from '../captionLabel';
import { textLine } from './fixtures';

const rect = { x: 0, y: 0, width: 0.5, height: 0.25 };

function setupCanvas(ruleRows: number[] = []) {
  const toDataURL = vi.fn((type: string, _quality?: number) => `data:${type};base64,AA==`);
  const drawImage = vi.fn();
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 0, height: 0, toDataURL,
      getContext: () => ({ getImageData: (_x: number, _y: number, width: number, height: number) => {
        const data = new Uint8ClampedArray(width * height * 4).fill(255);
        for (const row of ruleRows) {
          const offset = Math.floor(row * height) * width;
          data.fill(0, 4 * (offset + Math.floor(width * 0.08)), 4 * (offset + Math.floor(width * 0.92)));
        }
        return { width, height, data };
      }, drawImage }),
    }),
  });
  const getViewport = vi.fn(({ scale }: { scale: number }) => ({ width: scale * 100, height: scale * 200 }));
  const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  const doc = { getPage: async () => ({ getViewport, render }) } as unknown as PDFDocumentProxy;
  return { doc, render, getViewport, toDataURL, drawImage };
}

afterEach(() => vi.unstubAllGlobals());

describe('PDF crops', () => {
  it('encodes WebP at quality 0.9 and respects a custom scale after caching the default bitmap', async () => {
    const { doc, getViewport, toDataURL, drawImage } = setupCanvas();
    await recropPageRegion(doc, 1, rect);
    expect(await recropPageRegion(doc, 1, rect, 4)).toMatch(/^data:image\/webp/);
    expect(getViewport.mock.calls).toEqual([[{ scale: 2 }], [{ scale: 4 }]]);
    expect(drawImage.mock.lastCall?.slice(-2)).toEqual([200, 200]);
    expect(toDataURL).toHaveBeenCalledWith('image/webp', 0.9);
  });

  it('falls back to PNG when WebP is unavailable', async () => {
    const { doc, toDataURL } = setupCanvas();
    toDataURL.mockReturnValueOnce('data:,');
    expect(await recropPageRegion(doc, 1, rect)).toMatch(/^data:image\/png/);
    expect(toDataURL).toHaveBeenLastCalledWith('image/png');
  });

  it('cancels an active render and does not report a completed asset', async () => {
    const { doc, render } = setupCanvas();
    const controller = new AbortController();
    const onProgress = vi.fn();
    let rejectRender: (reason: Error) => void;
    const promise = new Promise<void>((_, reject) => { rejectRender = reject; });
    const cancel = vi.fn(() => rejectRender(new Error('Rendering cancelled')));
    render.mockImplementationOnce(() => {
      queueMicrotask(() => controller.abort());
      return { cancel, promise };
    });
    const lines = { 1: [textLine('Figure 1: Overview.')] };
    await expect(extractAssets(doc, lines, { signal: controller.signal, onProgress }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(cancel).toHaveBeenCalledOnce();
    expect(onProgress).not.toHaveBeenCalled();
  });
});

describe('structured PDF assets', () => {
  it('crops statement lines up to proof or the next heading, inside their own column', async () => {
    const { doc } = setupCanvas();
    const lines = [
      textLine('Theorem 2 (Bound). Every sequence converges.', { y: 0.10, width: 0.39 }),
      textLine('under these conditions.', { y: 0.118, width: 0.39 }),
      textLine('Proof. First consider the limit.', { y: 0.137, width: 0.39 }),
      textLine('Lemma 1: The sequence is bounded.', { y: 0.31, width: 0.39 }),
      textLine('Proposition 3. The limit is unique.', { y: 0.328, width: 0.39 }),
      ...[0.10, 0.118, 0.31, 0.328].map(y => textLine('Text from the neighboring column.', { x: 0.52, y, width: 0.40 })),
    ];
    const assets = await extractAssets(doc, { 1: lines });
    expect(Object.keys(assets)).toEqual(['thm-2', 'lem-1', 'prop-3']);
    const { cropRect: crop, imageUrl } = assets['thm-2'];
    expect(imageUrl).toMatch(/^data:image/);
    expect(crop.x + crop.width).toBeLessThan(0.52);
    expect(crop.y + crop.height).toBeGreaterThanOrEqual(0.13);
    expect(crop.y + crop.height).toBeLessThan(0.137);
    expect(assets['lem-1'].cropRect.height).toBeLessThan(0.03);
  });

  it('includes the enclosing rules and cuts off the following prose even without a blank line', async () => {
    const { doc } = setupCanvas([0.10, 0.13, 0.19]);
    const assets = await extractAssets(doc, { 1: [
      textLine('Algorithm 1: Sample', { y: 0.112 }),
      textLine('Input: a distribution', { y: 0.135 }),
      textLine('Draw a value', { y: 0.155 }),
      textLine('Return the value', { y: 0.175 }),
      textLine('The results are shown below.', { y: 0.198 }),
    ] });
    const { y, height } = assets['alg-1'].cropRect;
    expect(y).toBeLessThanOrEqual(0.10);
    expect(y + height).toBeGreaterThan(0.19);
    expect(y + height).toBeLessThan(0.198);
  });

  it('collects pseudocode and previews numbered English and Chinese section and appendix headings', async () => {
    const { doc } = setupCanvas();
    const lines = [
      textLine('Algorithm 9 runs in linear time.', { y: 0.05 }),
      textLine('Algorithm 1: Normalize scores', { y: 0.12 }),
      textLine('Input: scores', { y: 0.14, x: 0.10 }),
      textLine('1 Return the normalized scores', { y: 0.16, x: 0.12 }),
      textLine('We measure performance.', { y: 0.24 }),
      textLine('3.2 Multi-Head Attention', { y: 0.34 }),
      textLine('Appendix B.1', { y: 0.5 }), textLine('A Hyperparameters', { y: 0.6 }),
      textLine('4.1 多头注意力', { y: 0.75 }), textLine('算法 2：采样', { y: 0.82 }),
      textLine('定义 2：距离。', { y: 0.85 }), textLine('Theorem 8. In bibliography.', { y: 0.95 }),
    ];
    const assets = await extractAssets(doc, { 1: lines }, { refRange: { startPage: 1, endPage: 1, startY: 0.92, endY: 1 } });
    expect(Object.keys(assets)).toEqual(['alg-1', 'sec-3.2', 'app-b.1', 'app-a', 'sec-4.1', 'alg-2', 'def-2']);
    const { y, height } = assets['alg-1'].cropRect;
    expect(y).toBeLessThan(0.12);
    expect(y + height).toBeGreaterThanOrEqual(0.172);
    expect(y + height).toBeLessThan(0.24);
    expect(assets['sec-3.2'].cropRect.height).toBeCloseTo(0.25, 2);
  });
});

describe('caption labels, CVPR bottom tables, and half-page column clamp', () => {
  it('supports Roman numerals, no-dot captions, and (continued) while rejecting inline prose references', () => {
    expect(parseCaptionLabel('TABLE I. Source parameters for GW150914.')).toMatchObject({
      kind: 'table',
      number: 'I',
      label: 'Table I',
    });
    expect(parseCaptionLabel('FIG. IV: Detector strain spectra.')).toMatchObject({
      kind: 'figure',
      number: 'IV',
      label: 'Figure IV',
    });
    expect(parseCaptionLabel('Fig 7. Topological signatures: persistence encodes peak isolation.')).toMatchObject({
      kind: 'figure',
      number: '7',
      label: 'Figure 7',
    });
    expect(parseCaptionLabel('Table 6. (continued) (b) The nine PTI descriptors.')).toMatchObject({
      kind: 'table',
      number: '6',
      label: 'Table 6',
      continued: true,
    });

    // Inline prose references must NEVER hijack captions
    expect(parseCaptionLabel('Fig. 3) that measures gravitational-wave strain as a difference')).toBeNull();
    expect(parseCaptionLabel('Fig. 6 (middle) shows the behaviors of ResNets.')).toBeNull();
    expect(parseCaptionLabel('Table 13 compares the localization results.')).toBeNull();
    expect(parseCaptionLabel('Table 2 maps each component to the shape information captured.')).toBeNull();
    expect(parseCaptionLabel('Fig. 4 shows the search results.')).toBeNull();
    expect(parseCaptionLabel('Table I in Section 2 discusses parameters.')).toBeNull();
  });

  function setupBoxCanvas(boxes: Array<{ x0: number; x1: number; y0: number; y1: number; rules?: number[] }>) {
    const toDataURL = vi.fn((type: string) => `data:${type};base64,AA==`);
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        toDataURL,
        getContext: () => ({
          getImageData: (_x: number, _y: number, width: number, height: number) => {
            const data = new Uint8ClampedArray(width * height * 4).fill(255);
            const paint = (x0: number, x1: number, y0: number, y1: number) => {
              const px0 = Math.max(0, Math.floor(x0 * width));
              const px1 = Math.min(width - 1, Math.ceil(x1 * width));
              const py0 = Math.max(0, Math.floor(y0 * height));
              const py1 = Math.min(height - 1, Math.ceil(y1 * height));
              for (let y = py0; y <= py1; y += 1) {
                for (let x = px0; x <= px1; x += 1) {
                  const o = (y * width + x) * 4;
                  data[o] = 0;
                  data[o + 1] = 0;
                  data[o + 2] = 0;
                }
              }
            };
            for (const b of boxes) {
              paint(b.x0, b.x1, b.y0, b.y1);
              for (const r of b.rules ?? []) paint(b.x0, b.x1, r, r + 0.002);
            }
            return { width, height, data };
          },
          drawImage: vi.fn(),
        }),
      }),
    });
    const getViewport = vi.fn(({ scale }: { scale: number }) => ({ width: scale * 300, height: scale * 400 }));
    const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
    const doc = { getPage: async () => ({ getViewport, render }) } as unknown as PDFDocumentProxy;
    return { doc };
  }

  it('uses the lower band for a top-captioned table and isolates two stacked figures', async () => {
    const { doc } = setupBoxCanvas([
      { x0:0.10, x1:0.82, y0:0.16, y1:0.255, rules:[0.16,0.20,0.255] },
      { x0:0.10, x1:0.82, y0:0.36, y1:0.48 },
      { x0:0.10, x1:0.82, y0:0.62, y1:0.76 },
    ]);
    const lines = [
      textLine('Table 1. Results on all folds',{y:0.10,width:0.61}),
      textLine('including held-out datasets.',{y:0.117,width:0.57}),
      textLine('We now compare the two algorithms.',{y:0.29,width:0.68}),
      textLine('(a)',{y:0.482,width:0.03,x:0.2}),
      textLine('Figure 1. First diagram.',{y:0.515,width:0.62}),
      textLine('Figure 2. Second diagram.',{y:0.795,width:0.62}),
      textLine('Body prose resumes below the figures.',{y:0.85,width:0.70}),
    ];
    const assets = await extractAssets(doc,{1:lines});
    expect(assets['tab-1'].caption).toContain('including held-out datasets.');
    for (const [key,top,bottom] of [['tab-1',0.129,0.29],['fig-1',0.30,0.515],['fig-2',0.53,0.795]] as const) {
      const rect=assets[key].cropRect;
      expect(rect.y).toBeGreaterThanOrEqual(top);
      expect(rect.y+rect.height).toBeLessThanOrEqual(bottom);
    }
  });

  it('rescues CVPR bottom-captioned tables by scanning upward when table ink and rules lie above the caption', async () => {
    const { doc } = setupBoxCanvas([
      { x0: 0.08, x1: 0.45, y0: 0.12, y1: 0.25, rules: [0.12, 0.16, 0.25] },
    ]);
    const lines = [
      textLine('Table 2. Top-1 error on ImageNet validation.', { x: 0.08, y: 0.27, width: 0.38 }),
      textLine('We evaluate our models on standard benchmarks.', { x: 0.08, y: 0.30, width: 0.38 }),
      textLine('All training hyperparameters follow standard setups.', { x: 0.08, y: 0.32, width: 0.38 }),
      ...[0.12, 0.14, 0.16, 0.18].map((y) =>
        textLine('Right column prose paragraph line continues here.', { x: 0.51, y, width: 0.39 }),
      ),
    ];
    const assets = await extractAssets(doc, { 1: lines });
    expect(assets['tab-2']).toBeDefined();
    expect(assets['tab-2'].cropRect.y).toBeLessThan(0.15);
    expect(assets['tab-2'].cropRect.y + assets['tab-2'].cropRect.height).toBeLessThanOrEqual(0.28);
  });

  it('clamps half-page figures to their own half when the opposite half contains aligned body prose (ResNet p4)', async () => {
    const { doc } = setupBoxCanvas([
      // Left half diagram ink + right half prose ink
      { x0: 0.08, x1: 0.44, y0: 0.10, y1: 0.74 },
      { x0: 0.51, x1: 0.90, y0: 0.10, y1: 0.74 },
    ]);
    const lines = [
      textLine('Figure 3. Example network architectures for ImageNet.', { x: 0.08, y: 0.80, width: 0.36 }),
      ...[0.10, 0.12, 0.14, 0.16, 0.18].map((y) =>
        textLine('Residual Network. Based on the above plain network we add.', { x: 0.505, y, width: 0.39 }),
      ),
    ];
    const assets = await extractAssets(doc, { 1: lines });
    expect(assets['fig-3']).toBeDefined();
    expect(assets['fig-3'].cropRect.x + assets['fig-3'].cropRect.width).toBeLessThanOrEqual(0.505);
  });

  it('collects long multi-line captions (>5 lines) without breaking on opposite-column text', async () => {
    const { doc } = setupBoxCanvas([{ x0: 0.08, x1: 0.90, y0: 0.12, y1: 0.50 }]);
    const captionLines = Array.from({ length: 10 }, (_, idx) =>
      textLine(idx === 0 ? 'FIG. 1. First row shows strain data.' : `Continuation line ${idx + 1} of the caption.`, {
        x: 0.08,
        y: 0.55 + idx * 0.015,
        width: 0.82,
      }),
    );
    const assets = await extractAssets(doc, { 1: captionLines });
    expect(assets['fig-1']).toBeDefined();
    expect(assets['fig-1'].caption).toContain('Continuation line 10');
  });
});
