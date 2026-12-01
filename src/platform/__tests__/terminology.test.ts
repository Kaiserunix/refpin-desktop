// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { desktopAdapter } from '../desktopAdapter';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

beforeEach(() => { invoke.mockReset(); });
afterEach(() => { vi.restoreAllMocks(); });

it('uses the terminology command names, language keys and domain order understood by Rust', async () => {
  const classify = { arxivCategory: 'eess.SY', title: 'Power-grid LLM', abstractText: 'Power systems', headings: ['Methods'] };
  const resolve = { paperHash: 'paper', domains: ['ee_power', 'nlp'] as ('ee_power' | 'nlp')[], srcLang: 'en', dstLang: 'zh-CN' };
  const key = { domain: 'ee_power' as const, srcLang: 'en', dstLang: 'zh-CN' };
  const edit = { ...key, term: 'Transformer', translation: '变压器', locked: true };
  const remove = { ...key, term: 'Transformer' };
  const install = { domain: key.domain, mirrorUrl: 'https://mirror.example/manifest.json' };
  const dispatch = vi.spyOn(window, 'dispatchEvent');
  const pack = { domain: key.domain, version: '1.0', sha256: 'a'.repeat(64), sourceUrl: null, termCount: 5, installedAt: 12 };
  const domains = [{ domain: 'ee_power', confidence: 0.9 }, { domain: 'nlp', confidence: 0.6 }];
  invoke.mockResolvedValueOnce(domains);
  expect(await desktopAdapter.classifyPaperDomains(classify)).toEqual(domains);
  await desktopAdapter.resolveGlossary(resolve);
  await desktopAdapter.listDomainTerms(key);
  await desktopAdapter.upsertDomainTerm(edit);
  await desktopAdapter.deleteDomainTerm(remove);
  await desktopAdapter.listPacks();
  invoke.mockResolvedValueOnce(pack);
  expect(await desktopAdapter.installPack(install)).toEqual(pack);
  expect(invoke.mock.calls.map(call => call.slice(0, 2))).toEqual([
    ['terminology_classify_paper', classify], ['terminology_resolve_glossary', resolve],
    ['terminology_list_domain_terms', key], ['terminology_upsert_domain_term', edit],
    ['terminology_delete_domain_term', remove], ['terminology_list_packs', undefined],
    ['terminology_install_pack', install],
  ]);
  expect(dispatch.mock.calls.map(([event]) => event.type)).toEqual(['refpin-sync-write', 'refpin-sync-write']);
});

it('passes persisted revisions through to polish, returns stale results verbatim and propagates failed writes', async () => {
  const key = { paperHash: 'paper', providerKey: 'local', model: 'fast', targetLang: 'zh-CN' };
  const draft = { blockHash: 'b0', encodedText: '结果 [[M0]]', translatedText: '结果 x' };
  const patch = { ...draft, baseHash: 'rev-3' };
  const glossaryFingerprint = 'terms-v1';
  await desktopAdapter.getTranslationRecords(key);
  invoke.mockResolvedValueOnce({ b0: 'rev-3' });
  expect(await desktopAdapter.putTranslationDrafts(key, glossaryFingerprint, [draft])).toEqual({ b0: 'rev-3' });
  invoke.mockResolvedValueOnce(false);
  expect(await desktopAdapter.polishTranslations(key, glossaryFingerprint, [patch])).toBe(false);
  await desktopAdapter.schedulerSetPriority('paper-request', 220);
  expect(invoke.mock.calls.map(call => call.slice(0, 2))).toEqual([
    ['db_get_translation_records', key],
    ['db_put_translation_drafts', { ...key, glossaryFingerprint, entries: [draft] }],
    ['db_polish_translations', { ...key, glossaryFingerprint, entries: [patch] }],
    ['llm_scheduler_set_priority', { requestId: 'paper-request', priority: 220 }],
  ]);
  invoke.mockRejectedValueOnce(new Error('disk full'));
  await expect(desktopAdapter.putTranslationDrafts(key, glossaryFingerprint, [draft])).rejects.toThrow('disk full');
});
