import { Languages, Loader2, RefreshCw, Settings, Square } from 'lucide-react';
import clsx from 'clsx';
import type { TranslatedBlock } from '../../engine/pdfParagraphs';
import type { NormalizedRect } from '../../types/paper';
import type { DesktopTranslationController } from '../../services/useDesktopTranslation';

interface BilingualSidePaneProps {
  currentPage: number;
  numPages: number;
  width: number;
  translation: DesktopTranslationController;
  onJumpToRect: (pageNumber: number, rect: NormalizedRect) => void;
  onOpenSettings: () => void;
}

/**
 * Right-side streaming bilingual companion pane.
 * Avoids double-rendering PDF Canvas and prevents formula clipping or text overflow.
 */
export function BilingualSidePane({
  currentPage,
  numPages,
  width,
  translation,
  onJumpToRect,
  onOpenSettings,
}: BilingualSidePaneProps) {
  const { blocksByPage, donePages, running, error, retryBlock, resume, stop } = translation;
  const pageBlocks: TranslatedBlock[] = blocksByPage[currentPage] ?? [];

  return (
    <aside
      style={{ width }}
      className="flex h-full min-h-0 shrink-0 flex-col border-l border-paper-border bg-paper-card"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-paper-border bg-paper-bg/60 px-3">
        <Languages className="h-3.5 w-3.5 text-paper-gold" />
        <span className="text-xs font-semibold text-paper-ink">
          双语伴读 · P.{currentPage}
        </span>
        <span className="rounded bg-paper-goldbg px-1.5 py-0.5 font-mono text-[11px] text-paper-goldtext">
          {donePages}/{numPages}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {running ? (
            <button
              type="button"
              onClick={stop}
              title="暂停翻译"
              className="inline-flex items-center gap-1 rounded-md bg-paper-ink px-2 py-1 text-[11px] text-paper-card"
            >
              <Loader2 className="h-3 w-3 animate-spin" />
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
          ) : (
            donePages < numPages && (
              <button
                type="button"
                onClick={resume}
                className="rounded-md bg-paper-gold px-2 py-1 text-[11px] font-medium text-paper-card"
              >
                继续
              </button>
            )
          )}
          <button
            type="button"
            onClick={onOpenSettings}
            title="翻译模型设置"
            className="rounded-md p-1 text-paper-muted hover:bg-paper-bg hover:text-paper-ink"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="border-b border-paper-goldborder bg-paper-goldbg px-3 py-2 text-xs text-paper-ink">
          {error}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        {pageBlocks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-paper-muted">
            {running ? (
              <>
                <Loader2 className="mb-2 h-4 w-4 animate-spin text-paper-gold" />
                正在提取并翻译第 {currentPage} 页…
              </>
            ) : (
              '当前页暂无可译正文段落（或正在等待配置 API）。'
            )}
          </div>
        ) : (
          pageBlocks.map((block) => (
            <article
              key={block.id}
              className="group rounded-lg border border-paper-border bg-paper-bg/50 p-2.5 transition hover:border-paper-goldborder hover:bg-paper-card"
            >
              <button
                type="button"
                onClick={() => onJumpToRect(block.pageNumber, block.rect)}
                className={clsx(
                  'block w-full text-left leading-relaxed text-paper-ink',
                  block.isHeading ? 'text-[13px] font-semibold' : 'text-xs',
                )}
              >
                {block.translated || (
                  <span className="italic text-paper-muted">翻译中…</span>
                )}
              </button>
              <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-paper-border/60 pt-1.5">
                <p className="line-clamp-1 flex-1 text-[11px] text-paper-muted" title={block.text}>
                  {block.text}
                </p>
                <button
                  type="button"
                  onClick={() => void retryBlock(block.pageNumber, block.id)}
                  title="重新翻译该段落"
                  className="shrink-0 rounded p-1 text-paper-muted opacity-0 transition hover:bg-paper-bg hover:text-paper-gold group-hover:opacity-100"
                >
                  <RefreshCw className="h-3 w-3" />
                </button>
              </div>
            </article>
          ))
        )}
      </div>
    </aside>
  );
}
