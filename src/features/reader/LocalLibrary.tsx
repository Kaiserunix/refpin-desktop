import { useEffect, useState } from 'react';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { useI18n } from '../../i18n';
import type { LibraryPdf } from '../../domain/desktop';

export function LocalLibrary({ open }: { open: (path: string) => void }) {
  const { t } = useI18n();
  const [rows, setRows] = useState<LibraryPdf[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!desktopAdapter.isDesktop()) return;
    let active = true,
      timer: number | undefined,
      generation = 0;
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
      if (active && current === generation) timer = window.setTimeout(() => void scan(true), 10000);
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
    <section>
      <h2 className="mb-2 text-xs text-paper-muted">{t('library.external')}</h2>
      {error && <p role="status">{error}</p>}
      <div className="max-h-64 overflow-auto">
        {rows.map((f) => (
          <button
            type="button"
            key={f.path}
            title={f.path}
            className="block w-full rounded-lg px-2 py-1.5 text-left text-sm hover:bg-paper-card"
            onClick={() => open(f.path)}
          >
            {f.title}
            <small className="block text-paper-muted">
              {[f.authors.join(', '), f.year, f.filename].filter(Boolean).join(' · ')}
            </small>
          </button>
        ))}
      </div>
    </section>
  );
}
