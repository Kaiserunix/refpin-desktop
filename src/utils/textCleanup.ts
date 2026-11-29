const ligatures = ['ff', 'fi', 'fl', 'ffi', 'ffl'];

export function normalizePdfGlyphs(text: string): string {
  return text
    .replace(/[\uFB00-\uFB04]/g, (ch) => ligatures[ch.charCodeAt(0) - 0xfb00])
    .replace(/\u2212/g, '-');
}

export function cleanPdfSelectedText(raw: string): string {
  return normalizePdfGlyphs(raw)
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n(?:[^\S\n]*\n)+/)
    .map((paragraph) => paragraph
      .replace(/([A-Za-z])-[^\S\n]*\n[^\S\n]*(?=[a-z])/g, '$1')
      .replace(/\s+/g, ' ')
      .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff65]) (?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff65])/gu, '$1')
      .trim())
    .join('\n\n');
}

const CJK_OR_PUNCT_CLASS =
  '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}.,;:!?()\\[\\]{}<>/\\\\\\-_+=~`\'"·。、，；：！？（）【】《》]';
const SPACE_AFTER_CJK_OR_PUNCT_RE = new RegExp(`(?<=${CJK_OR_PUNCT_CLASS})\\s+`, 'gu');
const SPACE_BEFORE_CJK_OR_PUNCT_RE = new RegExp(`\\s+(?=${CJK_OR_PUNCT_CLASS})`, 'gu');

function canonicalizeForSourceCompare(text: string): string {
  return normalizePdfGlyphs(text)
    .trim()
    .normalize('NFKC')
    .replace(/\u3002/g, '.')
    .replace(/\u3001/g, ',')
    .replace(/[\u201C\u201D\u300C\u300D\u300E\u300F]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(SPACE_AFTER_CJK_OR_PUNCT_RE, '')
    .replace(SPACE_BEFORE_CJK_OR_PUNCT_RE, '')
    .replace(/(?<=[A-Za-z\u0370-\u03FF])_(?=[A-Za-z0-9]+)/g, '');
}

/**
 * Compares translated text against source text using NFKC + CJK/punctuation whitespace
 * and math-subscript underscore normalization so PDF CJK Compatibility Ideographs and
 * minor typographic spacing differences never duplicate Chinese source paragraphs in
 * Bilingual Reflow or BilingualSidePane.
 */
export function differsFromSourceText(source: string, translated?: string | null): boolean {
  const tr = translated?.trim() ?? '';
  if (!tr) return false;
  return canonicalizeForSourceCompare(tr) !== canonicalizeForSourceCompare(source);
}
