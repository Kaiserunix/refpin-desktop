import type {
  GlossaryEntry,
  GlossaryMention,
  InlineCitation,
  RichSegment,
} from '../types/paper';

export interface TokenizedBlock {
  tokenizedText: string;
  citations: InlineCitation[];
  glossaryMentions: GlossaryMention[];
  mathSpans: string[];
}

export function tokenizeBlockText(
  text: string,
  citations: InlineCitation[] = [],
  glossaryMentions: GlossaryMention[] = [],
): TokenizedBlock {
  return {
    tokenizedText: text,
    citations,
    glossaryMentions,
    mathSpans: [],
  };
}

export function restoreTranslatedSegments(
  translatedText: string,
  _tokenized: TokenizedBlock,
  _glossaryMap?: Record<string, GlossaryEntry>,
): { text: string; segments: RichSegment[] } {
  return {
    text: translatedText,
    segments: translatedText ? [{ kind: 'text', text: translatedText }] : [],
  };
}
