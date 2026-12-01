import type { TextLine } from './types';

interface FrontMatterGroup {
  role: 'title' | 'author' | 'footnote';
  lines: TextLine[];
}

const bodyStart = /^(?:(?:[IVX]+|\d+(?:\.\d+)*)\.?\s+)?(?:abstract|introduction|摘要|引言)(?:\s*$|\s*[:：—–])|^\d+(?:\.\d+)*\.?\s+[A-Z]\p{L}+/iu;
const banner = /(?:\barXiv\s*:|\bpermission\b|\battribution\b|\bcopyright\b|©|\bproceedings of\b|\bconference on\b|\bpreprint\b)/i;
const affiliation = /(?:@|\b(?:university|institute|research|laborator(?:y|ies)|college|department|faculty|school|academy|centre|center|google|microsoft|openai)\b)/i;
const namePart = /^(?:\p{Lu}[\p{L}\p{M}.'’–-]*|de|van|von|der|da|dos|del)$/u;

function looksLikeName(line: TextLine): boolean {
  const words = line.text.trim().replace(/[\s*∗†‡\d¹²³⁴⁵⁶⁷⁸⁹,]+$/u, '').split(/\s+/);
  return words.length >= 2 && words.length <= 7 && words.every(w => namePart.test(w));
}

function center(line: TextLine): number {
  return line.rect.x + line.rect.width / 2;
}

function authorGroups(lines: TextLine[]): FrontMatterGroup[] {
  const rows: TextLine[][] = [];
  for (const line of lines) {
    const row = rows.at(-1);
    if (row && line.rect.y - row[0].rect.y < line.rect.height * 0.55) row.push(line);
    else rows.push([line]);
  }

  const groups: FrontMatterGroup[] = [];
  let entries: FrontMatterGroup[] = [];
  let previousY = -1;
  for (const row of rows) {
    row.sort((a, b) => a.rect.x - b.rect.x);
    const first = row[0];
    const gap = first.rect.y - previousY;
    previousY = first.rect.y;
    const names = row.every(line => looksLikeName(line) && !affiliation.test(line.text));
    // A title-cased institution can look like a name. Start a new name row
    // only after a row break or a completed set of contacts.
    if (names && (!entries.length || gap > first.rect.height * 1.65 ||
        entries.every(entry => entry.lines.at(-1)!.text.includes('@')))) {
      entries = row.map(line => ({ role: 'author', lines: [line] }));
      groups.push(...entries);
      continue;
    }
    if (gap > first.rect.height * 2.7 || row.some(line => line.text.length > 110 ||
        /[=<>]|^(?:Table|Figure|Fig\.)\s*\d/i.test(line.text))) {
      entries = [];
    }
    if (!entries.length) continue;
    for (const line of row) {
      const anchor = entries.reduce((a, b) =>
        Math.abs(center(line) - center(a.lines[0])) <= Math.abs(center(line) - center(b.lines[0])) ? a : b);
      if (!anchor.lines.at(-1)!.text.includes('@') &&
          Math.abs(center(line) - center(anchor.lines[0])) <= Math.max(0.06, line.rect.width / 2)) {
        anchor.lines.push(line);
      }
    }
  }
  return groups.filter(group => group.lines.slice(1).some(line => affiliation.test(line.text)));
}

export function pageFrontMatter(lines: TextLine[], pageNumber: number): FrontMatterGroup[] {
  if (pageNumber !== 1 || !lines.length) return [];
  const sorted = [...lines].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const stop = sorted.find(line => bodyStart.test(line.text.trim()))?.rect.y ?? 0.6;
  const prose = sorted.filter(line => line.text.length > 30 && !banner.test(line.text));
  const body = prose.filter(line => line.rect.y > stop);
  const heights = (body.length ? body : prose).map(line => line.rect.height).sort((a, b) => a - b);
  const bodyHeight = heights[Math.floor(heights.length / 2)] ?? 0.012;
  const candidates = sorted.filter(line => line.rect.y < Math.min(stop, 0.35) &&
    line.rect.width > 0.08 && line.rect.height >= bodyHeight * 1.14 &&
    /\p{L}{2}/u.test(line.text) && !banner.test(line.text) && !line.text.includes('@'));
  const largest = candidates.reduce<TextLine | undefined>((best, line) =>
    !best || line.rect.height > best.rect.height ? line : best, undefined);
  if (!largest) return [];

  const title = [largest];
  const pos = sorted.indexOf(largest);
  for (const step of [-1, 1]) {
    let prev = largest;
    for (let i = pos + step; sorted[i]; i += step) {
      const next = sorted[i];
      if (!candidates.includes(next) || next.rect.height < largest.rect.height * 0.9 ||
          Math.abs(next.rect.y - prev.rect.y) > largest.rect.height * 1.65) break;
      if (step < 0) title.unshift(next);
      else title.push(next);
      prev = next;
    }
  }
  const groups: FrontMatterGroup[] = [];
  const preTitle = sorted.filter(l => l.rect.y < title[0].rect.y);
  if (preTitle.some(l => banner.test(l.text))) groups.push({ role: 'footnote', lines: preTitle });
  groups.push({ role: 'title', lines: title });
  const titleBottom = title.at(-1)!.rect.y + title.at(-1)!.rect.height;
  return groups.concat(authorGroups(sorted.filter(line => line.rect.y >= titleBottom && line.rect.y < stop)));
}
