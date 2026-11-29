/**
 * Wave-R0 contract stub for curated showcase translations.
 * Replaced in Wave-R1 with publication-grade translations for the 5-paper benchmark corpus.
 */

const TOKEN_ANCHOR_RE = /\[\[(?:C|G|M)\d+\]\]/g;

export function normalizeShowcaseSkeleton(text: string): string {
  return (text ?? '')
    .replace(TOKEN_ANCHOR_RE, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim();
}

export function lookupShowcaseTranslation(
  sourceText: string,
  targetLang: string,
  tokenizedText?: string,
): string | null {
  void sourceText;
  void targetLang;
  void tokenizedText;
  return null;
}
