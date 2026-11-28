import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { extractPdfPageBlocks, type TranslatedBlock } from '../engine/pdfParagraphs';
import type { GlossaryEntry } from '../types/paper';
import type { TranslateProfile, TranslateViewMode } from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';
import {
  hashBlockText,
  providerCacheKey,
  translateBatchViaLlm,
} from './desktopTranslator';

export interface DesktopTranslationController {
  blocksByPage: Record<number, TranslatedBlock[]>;
  donePages: number;
  running: boolean;
  error: string | null;
  retryBlock: (pageNumber: number, blockId: string) => Promise<void>;
  resume: () => void;
  stop: () => void;
}

const BATCH_SIZE = 4;

export function useDesktopTranslation(params: {
  pdfDoc: PDFDocumentProxy | null;
  paperHash: string | null;
  paperTitle: string;
  numPages: number;
  currentPage: number;
  mode: TranslateViewMode;
  profile: TranslateProfile;
  glossaryMap: Record<string, GlossaryEntry>;
  onMissingConfig?: () => void;
}): DesktopTranslationController {
  const {
    pdfDoc,
    paperHash,
    paperTitle,
    numPages,
    currentPage,
    mode,
    profile,
    glossaryMap,
    onMissingConfig,
  } = params;

  const [blocksByPage, setBlocksByPage] = useState<Record<number, TranslatedBlock[]>>({});
  const [donePages, setDonePages] = useState(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const glossaryRef = useRef(glossaryMap);
  glossaryRef.current = glossaryMap;

  const sqliteCacheRef = useRef<Map<string, string>>(new Map());
  const blocksCacheRef = useRef<Map<number, TranslatedBlock[]>>(new Map());
  const doneSetRef = useRef<Set<number>>(new Set());
  const runTokenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const stop = useCallback(() => {
    runTokenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
  }, []);

  const profileSig = JSON.stringify([
    providerCacheKey(profile),
    profile.model,
    profile.targetLang,
  ]);

  // Reset per-paper cache when switching paper or translation model/language
  useEffect(() => {
    stop();
    sqliteCacheRef.current = new Map();
    blocksCacheRef.current.clear();
    doneSetRef.current = new Set();
    setBlocksByPage({});
    setDonePages(0);
    setError(null);
  }, [pdfDoc, paperHash, profileSig, stop]);

  const runLoop = useCallback(async () => {
    if (!pdfDoc || !paperHash || numPages <= 0) return;
    const cfg = profileRef.current;
    const isLocal = /^http:\/\/(?:localhost|127\.0\.0\.1)\b/i.test(cfg.apiBaseUrl);
    if (!cfg.apiBaseUrl.trim() || !cfg.model.trim() || (!isLocal && !cfg.apiKey.trim())) {
      setError('请先配置翻译 API Key 或本地 Ollama 模型');
      onMissingConfig?.();
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const token = ++runTokenRef.current;
    setRunning(true);
    setError(null);

    const pKey = providerCacheKey(cfg);

    // 1. Hydrate all cached translations for this paper from SQLite in a single query
    if (sqliteCacheRef.current.size === 0) {
      try {
        const cached = await desktopAdapter.getTranslations(
          paperHash,
          pKey,
          cfg.model,
          cfg.targetLang,
        );
        if (token !== runTokenRef.current) return;
        for (const [k, v] of Object.entries(cached)) {
          sqliteCacheRef.current.set(k, v);
        }
      } catch {
        // Continue without cache
      }
    }

    const pickNextPage = (): number | null => {
      const cur = currentPageRef.current;
      // Prioritize current page, then adjacent pages, then sequential scan
      const priority = [cur, cur + 1, cur - 1, cur + 2].filter(
        (p) => p >= 1 && p <= numPages && !doneSetRef.current.has(p),
      );
      if (priority.length > 0) return priority[0];
      for (let p = 1; p <= numPages; p++) {
        if (!doneSetRef.current.has(p)) return p;
      }
      return null;
    };

    const translatePage = async (pageNumber: number) => {
      let blocks = blocksCacheRef.current.get(pageNumber);
      if (!blocks) {
        const extracted = await extractPdfPageBlocks(pdfDoc, pageNumber, controller.signal);
        if (token !== runTokenRef.current) return;
        blocks = extracted.map((b) => {
          const cached = sqliteCacheRef.current.get(hashBlockText(b.text));
          return cached ? { ...b, translated: cached } : { ...b };
        });
        blocksCacheRef.current.set(pageNumber, blocks);
        if (blocks.some((b) => b.translated)) {
          setBlocksByPage((prev) => ({ ...prev, [pageNumber]: [...blocks!] }));
        }
      }

      const pending = blocks.filter((b) => !b.translated);
      if (pending.length === 0) {
        doneSetRef.current.add(pageNumber);
        setDonePages(doneSetRef.current.size);
        return;
      }

      const batches: TranslatedBlock[][] = [];
      for (let i = 0; i < pending.length; i += BATCH_SIZE) {
        batches.push(pending.slice(i, i + BATCH_SIZE));
      }

      const concurrency = Math.max(1, Math.min(5, cfg.concurrency || 3));
      let cursor = 0;

      const worker = async () => {
        while (token === runTokenRef.current && !controller.signal.aborted) {
          const idx = cursor++;
          if (idx >= batches.length) return;
          const batch = batches[idx];
          const results = await translateBatchViaLlm(
            batch.map((b) => b.text),
            cfg,
            { paperTitle, glossaryMap: glossaryRef.current },
          );
          if (token !== runTokenRef.current || controller.signal.aborted) return;

          const toPersist: Array<{ blockHash: string; translatedText: string }> = [];
          batch.forEach((b, i) => {
            const text = results[i] || b.text;
            b.translated = text;
            const h = hashBlockText(b.text);
            sqliteCacheRef.current.set(h, text);
            toPersist.push({ blockHash: h, translatedText: text });
          });

          void desktopAdapter
            .putTranslations(paperHash, pKey, cfg.model, cfg.targetLang, toPersist)
            .catch(() => {});

          const snapshot = blocks!.map((b) => ({ ...b }));
          blocksCacheRef.current.set(pageNumber, snapshot);
          setBlocksByPage((prev) => ({ ...prev, [pageNumber]: snapshot }));
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, batches.length) }, () => worker()),
      );

      if (token === runTokenRef.current && !controller.signal.aborted) {
        doneSetRef.current.add(pageNumber);
        setDonePages(doneSetRef.current.size);
      }
    };

    try {
      while (token === runTokenRef.current && !controller.signal.aborted) {
        const nextPage = pickNextPage();
        if (nextPage === null) break;
        await translatePage(nextPage);
      }
    } catch (err) {
      if (token === runTokenRef.current && !controller.signal.aborted) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (token === runTokenRef.current) {
        setRunning(false);
      }
    }
  }, [pdfDoc, paperHash, paperTitle, numPages, onMissingConfig]);

  useEffect(() => {
    if (mode === 'off') {
      stop();
      return;
    }
    if (pdfDoc && paperHash && doneSetRef.current.size < numPages) {
      void runLoop();
    }
  }, [mode, pdfDoc, paperHash, numPages, profileSig, runLoop, stop]);

  const retryBlock = useCallback(
    async (pageNumber: number, blockId: string) => {
      if (!paperHash) return;
      const blocks = blocksCacheRef.current.get(pageNumber);
      const target = blocks?.find((b) => b.id === blockId);
      if (!target) return;
      const cfg = profileRef.current;
      try {
        const [translated] = await translateBatchViaLlm([target.text], cfg, {
          paperTitle,
          glossaryMap: glossaryRef.current,
        });
        target.translated = translated;
        const h = hashBlockText(target.text);
        sqliteCacheRef.current.set(h, translated);
        await desktopAdapter.putTranslations(
          paperHash,
          providerCacheKey(cfg),
          cfg.model,
          cfg.targetLang,
          [{ blockHash: h, translatedText: translated }],
        );
        const snapshot = blocks!.map((b) => ({ ...b }));
        blocksCacheRef.current.set(pageNumber, snapshot);
        setBlocksByPage((prev) => ({ ...prev, [pageNumber]: snapshot }));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [paperHash, paperTitle],
  );

  return {
    blocksByPage,
    donePages,
    running,
    error,
    retryBlock,
    resume: () => void runLoop(),
    stop,
  };
}
