import { useEffect, useState } from 'react';
import type { ScholarPaperHit } from '../../domain/desktop';
import type { ReferenceEntry } from '../../types/paper';
import { useI18n } from '../../i18n';
import { citationGraph } from '../../services/scholarLookup';
import { openRemotePaperInput } from '../../services/paperSession';
import { useCrossCanvasStore } from '../../state/crossCanvasStore';

export function CitationGraph({
  reference,
  tabId,
  paperHash,
  paperTitle,
}: {
  reference: ReferenceEntry;
  tabId?: string;
  paperHash?: string | null;
  paperTitle?: string;
}) {
  const { t } = useI18n();
  const [direction, setDirection] = useState<'references' | 'citations' | null>(null);
  const [rows, setRows] = useState<ScholarPaperHit[] | null>(null);
  const [error, setError] = useState(false);
  const [added, setAdded] = useState<string[]>([]);
  useEffect(() => {
    if (!direction) return;
    let active = true;
    setRows(null);
    setError(false);
    void citationGraph(reference, direction)
      .then((items) => {
        if (active) setRows(items);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [direction, reference]);
  function add(hit: ScholarPaperHit) {
    const ref = {
      ...reference,
      key: hit.id,
      title: hit.title,
      authors: hit.authors.join(', '),
      year: hit.year?.toString(),
      rawText: hit.bibtex,
    };
    useCrossCanvasStore
      .getState()
      .sendCardToCross({
        sourcePaperHash: paperHash ?? null,
        sourceTabId: tabId ?? null,
        sourceFileName: paperTitle ?? reference.title ?? reference.rawText,
        card: {
          id: hit.id,
          title: hit.title,
          kind: 'reference',
          pageNumber: reference.pageNumber,
          reference: ref,
          subtitle: ref.authors,
          textPreview: hit.abstractSnippet ?? undefined,
          createdAt: Date.now(),
        },
      });
    setAdded((prev) => [...prev, hit.id]);
  }
  return (
    <section className="mt-2 text-xs">
      <div className="flex gap-3">
        {(['references', 'citations'] as const).map((d) => (
          <button
            type="button"
            key={d}
            aria-expanded={direction === d}
            className="text-paper-goldtext"
            onClick={() => setDirection(direction === d ? null : d)}
          >
            {t(`graph.${d}`)}
          </button>
        ))}
      </div>
      {direction && (
        <div className="mt-2 max-h-48 overflow-y-auto" aria-live="polite">
          {error
            ? t('graph.error')
            : !rows
              ? t('scholar.loading')
              : !rows.length
                ? t('graph.empty')
                : rows.map((hit) => (
                    <article key={hit.id} className="border-t py-2">
                      <strong>{hit.title}</strong>
                      <div>
                        {[hit.year, hit.authors.slice(0, 2).join(', ')].filter(Boolean).join(' · ')}
                      </div>
                      <div className="flex gap-3">
                        {hit.openAccessPdfUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              void openRemotePaperInput(hit.openAccessPdfUrl!, hit.title, {
                                doi: hit.doi ?? undefined,
                                arxivId: hit.arxivId ?? undefined,
                              })
                            }
                          >
                            {t('scholar.pdf')}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={added.includes(hit.id)}
                          onClick={() => add(hit)}
                        >
                          {t(added.includes(hit.id) ? 'graph.added' : 'graph.add')}
                        </button>
                      </div>
                    </article>
                  ))}
        </div>
      )}
    </section>
  );
}
