import { groupParagraphBlocks, type PdfParagraphBlock } from '../engine/pdfParagraphs';
import type { CompactTextLine } from '../engine/pageLinesCache';
import { rectIoU } from '../engine/utils';
import type {
  CitationBacklink,
  GlossaryEntry,
  HighlightSelection,
  NormalizedRect,
  PaperAsset,
} from '../types/paper';
import type { ExplainTargetRequest, TranslateTargetLang } from '../domain/desktop';

const MAX_CONTEXT_LENGTH = 6000;
const EXCERPT_LENGTH = 1100;

const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}_]/u;
const HAN_CHAR_RE = /\p{Script=Han}/u;

export type ExplanationTarget =
  | { asset: Pick<PaperAsset, 'key' | 'label' | 'caption' | 'pageNumber'>; rect?: NormalizedRect }
  | { selection: HighlightSelection[] };

export interface EvidenceLocation {
  pageNumber: number;
  rect?: NormalizedRect;
}

export interface ExplanationContext {
  text: string;
  sources: EvidenceLocation[];
}

export interface ExplainPromptMessages {
  system: string;
  user: string;
  contextText: string;
}

/**
 * Returns true if `ch` is a non-CJK word character (Latin/Greek/digit/underscore/mark).
 * Used for boundary-safe glossary matching so short acronyms like "IN" never match inside "training",
 * while still matching terms adjacent to Chinese characters (e.g., "使用MHA结构").
 */
export function isLatinOrDigitWordChar(ch = ''): boolean {
  return Boolean(ch) && WORD_CHAR_RE.test(ch) && !HAN_CHAR_RE.test(ch);
}

/**
 * Boundary-safe check for whether `term` appears as a standalone mention inside `text`.
 * Pure Han terms match anywhere (Chinese running prose has no spaces); Latin/alphanumeric/symbol
 * terms must not be bounded immediately on either side by Latin/digit/underscore word characters.
 */
export function mentionsTerm(text: string, term: string): boolean {
  if (!term || !text || !text.includes(term)) return false;
  if (/^\p{Script=Han}+$/u.test(term)) return true;

  let pos = text.indexOf(term);
  while (pos >= 0) {
    const before = pos > 0 ? text[pos - 1] : '';
    const after = pos + term.length < text.length ? text[pos + term.length] : '';
    if (!isLatinOrDigitWordChar(before) && !isLatinOrDigitWordChar(after)) {
      return true;
    }
    pos = text.indexOf(term, pos + 1);
  }
  return false;
}

/**
 * Finds all boundary-safe occurrences of `term` inside `text`.
 */
export function findTermSpans(
  text: string,
  term: string,
): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  if (!term || !text || !text.includes(term)) return spans;
  const isHan = /^\p{Script=Han}+$/u.test(term);

  let pos = text.indexOf(term);
  while (pos >= 0) {
    const end = pos + term.length;
    if (isHan) {
      spans.push({ start: pos, end });
      pos = text.indexOf(term, end);
      continue;
    }
    const before = pos > 0 ? text[pos - 1] : '';
    const after = end < text.length ? text[end] : '';
    if (!isLatinOrDigitWordChar(before) && !isLatinOrDigitWordChar(after)) {
      spans.push({ start: pos, end });
      pos = text.indexOf(term, end);
    } else {
      pos = text.indexOf(term, pos + 1);
    }
  }
  return spans;
}

export function explanationCacheKey(
  paperHash: string,
  target: ExplanationTarget,
  lang: TranslateTargetLang,
) {
  // 归一化位置可区分不同页、不同栏的同文选区，同时消除缩放造成的亚像素误差。
  const key =
    'asset' in target
      ? target.asset.key
      : target.selection.map(({ pageNumber, text, rects }) => [
          pageNumber,
          text,
          rects[0]?.x.toFixed(3),
          rects[0]?.y.toFixed(3),
        ]);
  return JSON.stringify([paperHash, key, lang]);
}

function blockAt(blocks: PdfParagraphBlock[], rect?: NormalizedRect) {
  if (!rect) return;
  let best: PdfParagraphBlock | undefined;
  let score = 0;
  for (const block of blocks) {
    const overlap = rectIoU(block.rect, rect);
    if (overlap > score) {
      best = block;
      score = overlap;
    }
  }
  return best;
}

function excerpt(text: string, limit: number, focus = '') {
  const clean = text.trim();
  if (clean.length <= limit) return clean;
  const index = focus ? clean.indexOf(focus) : 0;
  const start = Math.max(0, Math.min(clean.length - limit + 2, index - Math.floor(limit / 3)));
  return (start ? '…' : '') + clean.slice(start, start + limit - (start ? 2 : 1)).trimEnd() + '…';
}

export function buildExplanationContext(
  target: ExplanationTarget,
  lines: Record<number, CompactTextLine[]>,
  backlinks: Record<string, CitationBacklink[]>,
  glossary: Record<string, GlossaryEntry>,
): ExplanationContext {
  const pages = new Map<number, PdfParagraphBlock[]>();
  const blocks = (page: number) => {
    if (!pages.has(page)) {
      pages.set(page, groupParagraphBlocks(lines[page] ?? [], page, 'explain', true));
    }
    return pages.get(page)!;
  };
  const sources = new Map<number, EvidenceLocation>();
  let text = '';
  const excerpts: string[] = [];
  const add = (
    label: string,
    value: string,
    location: EvidenceLocation,
    focus = '',
    limit = EXCERPT_LENGTH,
  ) => {
    const prefix = (text ? '\n\n' : '') + label + ' (p. ' + location.pageNumber + ')\n';
    const room = Math.min(limit, MAX_CONTEXT_LENGTH - text.length - prefix.length);
    if (room < 16 || !value.trim()) return;
    const passage = excerpt(value, room, focus);
    text += prefix + passage;
    excerpts.push(passage);
    if (!sources.has(location.pageNumber)) {
      sources.set(location.pageNumber, { pageNumber: location.pageNumber, rect: location.rect });
    }
  };

  if ('asset' in target) {
    const { asset } = target;
    add(
      'Target',
      asset.caption.includes(asset.label) ? asset.caption : asset.label + ' ' + asset.caption,
      { pageNumber: asset.pageNumber, rect: target.rect },
    );
    const seen = new Set<string>();
    for (const link of backlinks[asset.key] ?? []) {
      const block = blockAt(blocks(link.pageNumber), link.rect);
      if (!block || seen.has(block.id)) continue;
      if (
        link.pageNumber === asset.pageNumber &&
        asset.caption &&
        (block.text.startsWith(asset.caption) || asset.caption.startsWith(block.text))
      ) {
        continue;
      }
      seen.add(block.id);
      add('Discussion', block.text, link, link.rawText);
      // 同一页既有图注又有讨论时，页码优先定位到第一处正文讨论。
      if (sources.get(link.pageNumber)?.rect === target.rect) {
        sources.set(link.pageNumber, link);
      }
      if (seen.size === 3) break;
    }
  } else {
    const parts = target.selection;
    const first = parts[0];
    const last = parts[parts.length - 1];
    if (!first || !last) return { text: '', sources: [] };
    for (const part of parts) {
      add('Selected text', part.text, { pageNumber: part.pageNumber, rect: part.rects[0] });
      if (text.length >= MAX_CONTEXT_LENGTH - 48) break;
    }
    const start = blockAt(blocks(first.pageNumber), first.rects[0]);
    const end = blockAt(blocks(last.pageNumber), last.rects[last.rects.length - 1]);
    const nearby = (block: PdfParagraphBlock | undefined, step: -1 | 1) => {
      if (!block) return;
      const page = blocks(block.pageNumber);
      const adjacent =
        page[page.indexOf(block) + step] ??
        (step === -1 ? blocks(block.pageNumber - 1).slice(-1)[0] : blocks(block.pageNumber + 1)[0]);
      if (adjacent) {
        add(step === -1 ? 'Previous paragraph' : 'Next paragraph', adjacent.text, adjacent);
      }
    };
    if (start && !first.text.includes(start.text)) {
      add('Containing paragraph', start.text, start, first.text.slice(0, 60));
    }
    nearby(start, -1);
    nearby(end, 1);
  }

  const passages = excerpts.join('\n');
  for (const entry of Object.values(glossary)) {
    if (text.length >= MAX_CONTEXT_LENGTH - 48) break;
    if (mentionsTerm(passages, entry.term)) {
      add(
        'Definition',
        entry.term + ' = ' + entry.expansion,
        { pageNumber: entry.definedPage, rect: entry.definedRect },
        '',
        240,
      );
    }
  }
  return { text, sources: [...sources.values()] };
}

/**
 * Builds structured system/user messages for explaining a figure, table, equation, or text selection.
 */
export function buildExplainMessages(
  request: ExplainTargetRequest,
  targetLang: TranslateTargetLang,
): ExplainPromptMessages {
  const isZh = targetLang === 'zh-CN';
  const langLabel = isZh ? 'Simplified Chinese (简体中文)' : 'English';

  const kindGuidance: Record<ExplainTargetRequest['kind'], string> = {
    asset: isZh
      ? '解释该图表/表格的核心内容：1) 展示的对象、坐标轴或列含义与关键趋势/对比结论；2) 它在论文论证中的作用；3) 结合上下文讨论中的关键细节。'
      : 'Explain this figure/table clearly: (1) what it shows, axes/columns and key trends or comparisons; (2) its role in the paper argument; (3) concrete takeaways grounded in the citing passages.',
    equation: isZh
      ? '解析该公式：1) 逐项说明核心符号与变量含义（优先依据论文术语定义）；2) 说明公式的数学直觉、输入输出关系与推导意图；3) 说明它在方法中的作用。'
      : 'Break down this equation: (1) define each key symbol/variable (using the paper glossary when available); (2) explain the mathematical intuition and input/output relationships; (3) describe its role in the proposed method.',
    selection: isZh
      ? '精读解释所选段落：1) 用清晰学术中文概括核心意思；2) 拆解其中的专业术语、符号或隐含前提；3) 说明它与前后文及整篇论文主题的联系。'
      : 'Explain the selected passage: (1) summarize the core claim clearly; (2) unpack technical terminology, symbols, or assumptions; (3) connect it to the surrounding context and paper contribution.',
    term: isZh
      ? '结合当前点击段落的论文语境深度解读该学术术语或数学符号：1) 精确说明它在本句/本段中的具体角色与含义（对照中英文原词）；2) 阐明它与周围公式、变量或核心方法模块之间的逻辑关联；3) 提炼一条直白易懂的核心直觉要点。'
      : 'Explain this academic term or mathematical symbol strictly in the context of the clicked passage: (1) clarify its exact role and meaning in this sentence/paragraph; (2) explain how it connects to surrounding formulas, variables, or method components; (3) distill one intuitive takeaway.',
  };

  const system = [
    `You are RefPin's academic reading assistant. Respond in clear, structured Markdown in ${langLabel}.`,
    kindGuidance[request.kind],
    'Ground every statement strictly in the provided excerpts; if a detail is not in the excerpt, say so briefly instead of guessing.',
    'Keep math symbols, citations, and acronyms accurate. Use concise headings or bullet points for fast scanning.',
  ].join('\n');

  const sections: string[] = [];
  if (request.paperTitle?.trim()) {
    sections.push(`Paper: ${request.paperTitle.trim()}`);
  }

  const termZh = request.termZh?.trim() ?? '';
  const termEn = request.termEn?.trim() ?? '';
  const sourceBlockText = request.sourceBlockText?.trim() ?? '';
  const translatedBlockText = request.translatedBlockText?.trim() ?? '';
  const termDisplay =
    termZh && termEn && termZh.toLowerCase() !== termEn.toLowerCase()
      ? `${termZh} (${termEn})`
      : termZh || termEn || request.title.trim() || request.kind;

  if (request.kind === 'term') {
    sections.push(`Target (term, p. ${request.pageNumber}): ${termDisplay}`);
    if (termZh || termEn) {
      const pairParts: string[] = [];
      if (termZh) pairParts.push(`Chinese: ${termZh}`);
      if (termEn) pairParts.push(`English/Symbol: ${termEn}`);
      sections.push(`Term identity: ${pairParts.join(' | ')}`);
    }
    if (sourceBlockText) {
      sections.push(
        `Clicked paragraph (original source, p. ${request.pageNumber}):\n${excerpt(sourceBlockText, 1800, termEn || termZh)}`,
      );
    }
    if (translatedBlockText) {
      sections.push(
        `Clicked paragraph (translated, p. ${request.pageNumber}):\n${excerpt(translatedBlockText, 1800, termZh || termEn)}`,
      );
    }
    const rawText = request.text.trim();
    if (rawText && rawText !== sourceBlockText && rawText !== translatedBlockText) {
      sections.push(`Additional excerpt:\n${excerpt(rawText, 1600, termEn || termZh)}`);
    }
  } else {
    sections.push(
      `Target (${request.kind}, p. ${request.pageNumber}): ${request.title.trim() || request.kind}`,
    );
    if (request.text.trim()) {
      sections.push(`Excerpt:\n${excerpt(request.text, 2200)}`);
    }
  }

  const contextLines = (request.contextLines ?? [])
    .map((line) => line.trim())
    .filter(Boolean);
  if (contextLines.length > 0) {
    const joined = excerpt(contextLines.join('\n\n'), 2600);
    sections.push(`Surrounding context & citing discussions:\n${joined}`);
  }

  const combinedForGlossary = [
    request.title,
    termZh,
    termEn,
    request.text,
    sourceBlockText,
    translatedBlockText,
    ...contextLines,
  ]
    .filter(Boolean)
    .join('\n');
  const glossaryEntries = (request.glossaryTerms ?? [])
    .filter(
      (entry) =>
        entry.term &&
        (mentionsTerm(combinedForGlossary, entry.term) || request.glossaryTerms!.length <= 6),
    )
    .slice(0, 12);

  if (glossaryEntries.length > 0) {
    const lines = glossaryEntries.map(
      (entry) => `- ${entry.term}: ${entry.expansion} (p. ${entry.definedPage})`,
    );
    sections.push(`Paper terminology:\n${lines.join('\n')}`);
  }

  const contextText = sections.join('\n\n');
  const user =
    request.kind === 'term'
      ? isZh
        ? `请结合下方点击段落的原文与译文语境，用简体中文分 3 点深度解读「${termDisplay}」：\n1. **本段中的精确作用**：说明它在本句/本段中的具体含义与承担的角色；\n2. **与周围公式/方法的关联**：阐明它与上下文变量、公式或模块如何衔接；\n3. **一句话核心直觉**：提炼直白易记的关键直觉。\n\n${contextText}`
        : `Using the clicked paragraph context below, explain "${termDisplay}" concisely in 3 parts:\n1. **Exact role in this paragraph**\n2. **Connection to surrounding formulas / methods**\n3. **One intuitive takeaway**\n\n${contextText}`
      : isZh
        ? `请基于以下论文摘录，用简体中文给出清晰、准确且结构化的学术精读解释：\n\n${contextText}`
        : `Based on the paper excerpts below, provide a clear, accurate, structured academic explanation:\n\n${contextText}`;

  return { system, user, contextText };
}
