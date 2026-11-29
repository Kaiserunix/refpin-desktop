import type { RubyTermMode } from '../domain/desktop';
import type { GlossaryEntry, RichSegment } from '../types/paper';

export interface RubyTermEntry {
  id: string;
  zh: string;
  en: string;
  zhAliases?: readonly string[];
  domain?: 'nlp' | 'cv' | 'physics' | 'pharma' | 'econ' | 'general';
  strictBoundary?: boolean;
}

export interface AnnotateRubyOptions {
  mode?: RubyTermMode;
  glossaryMap?: Record<string, GlossaryEntry>;
  sourceText?: string;
  isHeading?: boolean;
  maxPerBlock?: number;
}

/**
 * Wave-R0 contract stub for the curated academic ruby lexicon.
 * Populated in Wave-R1 with multi-domain scholarly ZH <-> EN term pairs.
 */
export const ACADEMIC_RUBY_LEXICON: readonly RubyTermEntry[] = [];

/**
 * Wave-R0 pass-through stub for post-restoration ruby term annotation.
 * Replaced in Wave-R1 with longest-match-first, boundary-guarded ruby segmentation.
 */
export function annotateRubySegments(
  segments: RichSegment[],
  opts?: AnnotateRubyOptions,
): RichSegment[] {
  void opts;
  return segments;
}
