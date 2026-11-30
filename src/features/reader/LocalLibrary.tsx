import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useI18n } from '../../i18n';
import type { LibraryPdf } from '../../domain/desktop';

export function LocalLibrary({ open }: { open: (path: string) => void }) {
  const { t } = useI18n();
  const [rows, setRows] = useState<LibraryPdf[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!desktopAdapter.isDesktop()) return;
    let active = true;
    let timer: number | undefined;
    let generation = 0;
    let zotero: LibraryPdf[] = [];

    async function scan(watchedOnly: boolean) {
      const current = ++generation;
      window.clearTimeout(timer);
      try {
        const files = await desktopAdapter.scanLibrary(watchedOnly);
        if (!active || current !== generation) return;
        if (!watchedOnly) zotero = files.filter((f) => f.source === 'zotero');
        setRows(
          [...new Map([...files, ...zotero].map((f) => [f.path, f])).values()].sort((a, b) =>
            a.title.localeCompare(b.title),
          ),
        );
        setError('');
      } catch (e) {
        if (active && current === generation) setError(String(e));
      }
      if (active && current === generation) {
        timer = window.setTimeout(() => void scan(true), 10000);
      }
    }

    const refresh = () => void scan(false);
    refresh();
    window.addEventListener('refpin-library-changed', refresh);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener('refpin-library-changed', refresh);
    };
  }, []);

  if (!rows.length && !error) return null;

  return (
    <details className="refpin-disclosure">
      <summary>
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-paper-gold/80" aria-hidden="true" />
        <span>{t('library.externalCount', { count: rows.length })}</span>
      </summary>
      <div className="refpin-disclosure-body space-y-1.5">
        {error && (
          <p role="status" className="text-[11px] text-paper-muted">
            {error}
          </p>
        )}
        <div className="max-h-56 space-y-0.5 overflow-auto pr-1">
          {rows.map((f) => (
            <button
              type="button"
              key={f.path}
              title={f.path}
              className="block w-full rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-[var(--hover-wash)]"
              onClick={() => open(f.path)}
            >
              <span className="block truncate font-medium text-paper-ink/90">{f.title}</span>
              <span className="mt-0.5 block truncate text-[11px] text-paper-muted">
                {[f.source === 'zotero' ? 'Zotero' : null, f.authors.join(', '), f.year, f.filename]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </button>
          ))}
        </div>
      </div>
    </details>
  );
}
