import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PageLayoutZones, PaperAsset, RefRange } from '../types/paper';
import type { TextLine } from './types';

export interface DocLayoutPrior {
  isTwoCol: boolean;
  sampledPages: number;
  twoColPages: number;
}

export interface DetectPageLayoutZonesOptions {
  docIsTwoCol?: boolean;
  assets?: PaperAsset[];
  refRange?: RefRange | null;
}

export async function ensureDocLayoutPrior(doc: PDFDocumentProxy): Promise<DocLayoutPrior> {
  return {
    isTwoCol: false,
    sampledPages: Math.min(doc.numPages, 3),
    twoColPages: 0,
  };
}

export function isTwoColumnBand(lines: TextLine[], docIsTwoCol?: boolean): boolean {
  let left = 0;
  let right = 0;
  for (const line of lines) {
    if (line.column === 'left') left += 1;
    else if (line.column === 'right') right += 1;
  }
  if (left >= 4 && right >= 4) return true;
  return Boolean(docIsTwoCol && left > 0 && right > 0);
}

export async function detectPageLayoutZones(
  page: PDFPageProxy,
  lines: TextLine[],
  opts?: DetectPageLayoutZonesOptions,
): Promise<PageLayoutZones> {
  return {
    pageNumber: page.pageNumber,
    isTwoCol: isTwoColumnBand(lines, opts?.docIsTwoCol),
    zones: [],
    figureRects: [],
  };
}
