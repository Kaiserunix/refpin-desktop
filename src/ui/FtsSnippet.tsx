import { Fragment, type ReactNode } from 'react';

export type FtsSourceMessageKey =
  | 'fts.sourcePaper'
  | 'fts.sourceTranslation'
  | 'fts.sourceHighlight'
  | 'fts.sourcePin'
  | 'fts.sourceTerm'
  | 'fts.sourcePage'
  | 'fts.sourceEdge'
  | 'fts.sourceGroup'
  | 'fts.sourceCard';

/**
 * Pure-React renderer for SQLite FTS5 `snippet(..., '<b>', '</b>', '…', ...)` output.
 * Parses ONLY literal `<b>...</b>` highlight spans into `<mark>` elements without ever
 * using `dangerouslySetInnerHTML` (AGENTS.md Rule #5).
 */
export function renderFtsSnippet(raw: string): ReactNode {
  if (!raw) return null;
  const parts: ReactNode[] = [];
  const regex = /<b>([\s\S]*?)<\/b>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<Fragment key={key++}>{raw.slice(lastIndex, match.index)}</Fragment>);
    }
    if (match[1]) {
      parts.push(
        <mark
          key={key++}
          className="rounded-sm bg-paper-goldbg px-0.5 font-medium text-paper-goldtext"
        >
          {match[1]}
        </mark>,
      );
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < raw.length) {
    parts.push(<Fragment key={key++}>{raw.slice(lastIndex)}</Fragment>);
  }

  return parts.length > 0 ? parts : raw;
}

export function ftsSourceLabelKey(sourceKind: string): FtsSourceMessageKey {
  switch (sourceKind) {
    case 'translation':
      return 'fts.sourceTranslation';
    case 'highlight':
      return 'fts.sourceHighlight';
    case 'pin':
      return 'fts.sourcePin';
    case 'page_text':
      return 'fts.sourcePage';
    case 'cross_canvas_edge':
    case 'canvas_edge':
      return 'fts.sourceEdge';
    case 'cross_canvas_group':
    case 'canvas_group':
      return 'fts.sourceGroup';
    case 'cross_canvas_card':
      return 'fts.sourceCard';
    case 'term':
      return 'fts.sourceTerm';
    default:
      return 'fts.sourcePaper';
  }
}
