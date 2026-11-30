import type { NormalizedRect } from '../types/paper';
import type { TextLine } from './types';

export interface ColumnSample { text: string; rect: Pick<NormalizedRect, 'x' | 'y' | 'width'> }

// Repeated prose starts and right edges provide evidence even when columns have
// staggered baselines. Wide titles and short table cells do not vote.
export function columnGutters(lines: ColumnSample[]): number[] {
  return gutterEvidence(lines).map(g => g.x);
}

export function gutterEvidence(lines: ColumnSample[]): { x: number; top: number; bottom: number }[] {
  const groups: ColumnSample[][] = [];
  const samples = lines.filter(({ text, rect }) =>
    rect.width >= 0.15 && rect.width <= 0.49 && (text.match(/[\p{L}]{2,}/gu)?.length ?? 0) >= 3)
    .sort((a, b) => a.rect.x - b.rect.x);
  for (const line of samples) {
    const group = groups.at(-1);
    if (group && line.rect.x - group[0].rect.x < 0.014) group.push(line);
    else groups.push([line]);
  }
  const columns = groups.filter(group => new Set(group.map(l => Math.round(l.rect.y * 150))).size >= 4)
    .map(group => {
      const edges = group.map(l => l.rect.x + l.rect.width).sort((a, b) => a - b);
      const ys = group.map(l => l.rect.y);
      return {
        start: group[0].rect.x, end: edges[Math.floor(edges.length * 0.8)],
        top: Math.min(...ys), bottom: Math.max(...ys), count: group.length
      };
    });
  const gutters: { x: number; top: number; bottom: number }[] = [];
  // Indented paragraphs can produce a second start within the same column.
  const dominant = columns.filter(c => !columns.some(other => other !== c &&
    Math.abs(c.start - other.start) < 0.1 && (other.count > c.count || other.count === c.count && other.start < c.start)));
  if (dominant.length < 2 || dominant.length > 3) return [];
  // Two adjacent cells on one side of a wide table cannot establish the
  // reading order of an entire page.
  if (dominant[0].start > 0.28 || dominant[dominant.length - 1].end < 0.72) return [];
  for (let i = 1; i < dominant.length; i++) {
    const left = dominant[i - 1], right = dominant[i];
    const gap = right.start - left.end;
    if (gap < 0.004 || gap > 0.085 || Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top) < 0.045) return [];
    const gutter = (left.end + right.start) / 2;
    // A wide row flowing through a putative gutter inside the evidence band is
    // common in table-heavy single-column pages. Titles above the band do not vote.
    const crossings = lines.filter(({ text, rect }) => rect.y >= Math.max(left.top, right.top) &&
      rect.y <= Math.min(left.bottom, right.bottom) && rect.x < gutter - 0.07 &&
      rect.x + rect.width > gutter + 0.07 && text.trim().split(/\s+/).length >= 5);
    if (crossings.length >= Math.min(left.count, right.count) * 0.3) return [];
    gutters.push({ x: gutter, top: Math.max(left.top, right.top), bottom: Math.min(left.bottom, right.bottom) });
  }
  return gutters;
}

export function captionGutterBand(rect: NormalizedRect, gutters: number[]): [number, number] {
  const left = gutters.filter(g => g <= rect.x).at(-1) ?? 0.02;
  const right = gutters.find(g => g >= rect.x + rect.width) ?? 0.98;
  return [left, right];
}

// A spanning row closes the current column band. Successive spanning lines stay
// together so multi-line abstracts and captions remain single paragraph candidates.
export function columnRuns(lines: TextLine[], gutters: number[]): { column: number; lines: TextLine[] }[] {
  const runs: { column: number; lines: TextLine[] }[] = [];
  let columns: TextLine[][] = Array.from({ length: gutters.length + 1 }, () => []);
  const flush = () => {
    columns.forEach((lines, column) => { if (lines.length) runs.push({ column, lines }); });
    columns = columns.map(() => []);
  };
  // When only two of three columns are spanned, the third column is
  // independent. Read it as a continuous column beside the spanning object.
  if (gutters.length === 2) {
    const crosses = (line: TextLine, g: number) => line.rect.x < g - 0.004 && line.rect.x + line.rect.width > g + 0.004;
    const full = lines.filter(line => gutters.every(g => crosses(line, g)));
    if (full.length) {
      let top = -Infinity;
      for (const barrier of full.sort((a, b) => a.rect.y - b.rect.y)) {
        const band = lines.filter(line => !full.includes(line) && line.rect.y >= top && line.rect.y < barrier.rect.y);
        runs.push(...columnRuns(band, gutters));
        const previous = runs.at(-1);
        if (previous?.column === -1 && !band.length) previous.lines.push(barrier);
        else runs.push({ column: -1, lines: [barrier] });
        top = barrier.rect.y;
      }
      runs.push(...columnRuns(lines.filter(line => !full.includes(line) && line.rect.y >= top), gutters));
      return runs;
    }
    const open = gutters.findIndex(g => !lines.some(line => crosses(line, g)));
    if (open !== -1) {
      const left = lines.filter(line => line.rect.x + line.rect.width / 2 < gutters[open]);
      const right = lines.filter(line => line.rect.x + line.rect.width / 2 >= gutters[open]);
      return [
        ...columnRuns(left, gutters.slice(0, open)),
        ...columnRuns(right, gutters.slice(open + 1)).map(run => ({ ...run, column: run.column < 0 ? -1 : run.column + open + 1 })),
      ];
    }
  }
  for (const line of [...lines].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)) {
    const { x, width } = line.rect;
    if (gutters.some(g => x < g - 0.004 && x + width > g + 0.004)) {
      flush();
      const previous = runs.at(-1);
      if (previous?.column === -1) previous.lines.push(line);
      else runs.push({ column: -1, lines: [line] });
    } else {
      const column = gutters.filter(g => g < x + width / 2).length;
      columns[column].push(line);
    }
  }
  flush();
  return runs;
}
