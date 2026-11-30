import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TRANSLATE_PROFILE, type GlossaryTerm, type TranslationRecord,
} from '../../domain/desktop';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { runSectionTranslation, type SectionTranslationBlock } from '../desktopTranslator';

type Run = Parameters<typeof runSectionTranslation>[0];
type Scheduled = typeof desktopAdapter.schedulerExecute;

function block(id: string, text: string, pageNumber = 1): SectionTranslationBlock {
  return {
    id, blockHash: id, pageNumber, text, isHeading: false, isCaption: false, lineCount: 1,
    rect: { x: 0.1, y: 0.1, width: 0.8, height: 0.05 },
    tokenized: { tokenizedText: text, mathSpans: ['x + y'], citations: [], glossaryMentions: [] },
  };
}

function scenario(blocks: SectionTranslationBlock[], options: Partial<Run> = {}) {
  const records: Record<string, TranslationRecord> = {};
  const glossary: GlossaryTerm[] = [
    { term: 'Transformer', translation: '变压器', domain: 'ee_power', layer: 'standard', locked: false,
      alternatives: [{ domain: 'nlp', translation: 'Transformer' }] },
    { term: 'language model', translation: '语言模型', domain: 'nlp', layer: 'standard', locked: false, alternatives: [] },
    { term: 'meter', translation: '仪表', domain: null, layer: 'paper', locked: true, alternatives: [] },
  ];
  vi.spyOn(desktopAdapter, 'classifyPaperDomains').mockResolvedValue([{ domain: 'ee_power', confidence: 0.9 }, { domain: 'nlp', confidence: 0.7 }]);
  vi.spyOn(desktopAdapter, 'resolveGlossary').mockImplementation(async () => structuredClone(glossary));
  const upsert = vi.spyOn(desktopAdapter, 'upsertPaperTerm').mockImplementation(async record => {
    glossary.push({ term: record.term, translation: record.translation, domain: null, layer: 'llm', locked: false, alternatives: [] });
  });
  const get = vi.spyOn(desktopAdapter, 'getTranslationRecords').mockImplementation(async () => structuredClone(records));
  let revision = 0;
  const put = vi.spyOn(desktopAdapter, 'putTranslationDrafts').mockImplementation(async (_, glossaryFingerprint, entries) => {
    const revisions: Record<string, string> = {};
    for (const entry of entries) {
      const baseHash = String(++revision);
      records[entry.blockHash] = { ...entry, glossaryFingerprint, baseHash, reviewedAt: null, stage: 'draft' };
      revisions[entry.blockHash] = baseHash;
    }
    return revisions;
  });
  const polish = vi.spyOn(desktopAdapter, 'polishTranslations').mockResolvedValue(true);
  const reply: Scheduled = async req => req.taskKind === 'batch_translate' ? '初稿' : '[]';
  const chat = vi.spyOn(desktopAdapter, 'schedulerExecute').mockImplementation(reply);
  const onCommit = vi.fn<Run['onCommit']>();
  const onPreview = vi.fn<Run['onPreview']>();
  const run: Run = {
    profile: { ...DEFAULT_TRANSLATE_PROFILE, model: 'test', providerKind: 'ollama', polishMode: 'off' },
    paperHash: 'paper', title: 'Transformer meter and phasor', outline: [], blocks, generation: 39,
    signal: new AbortController().signal, currentPage: () => 1,
    trackRequest: () => () => {}, restore: (_block, encoded) => ({ text: encoded.replaceAll('[[M0]]', 'x + y'), segments: [] }),
    onCommit, onPreview, onPhase: vi.fn(), onDomains: vi.fn(), ...options,
  };
  return { run, records, chat, put, polish, get, upsert, onCommit, onPreview };
}

afterEach(() => vi.restoreAllMocks());

describe('streaming section translation', () => {
  it('freezes only uncovered metadata terms once, disambiguates the paragraph, and restores split anchors before preview and commit', async () => {
    const b = block('a', 'A language model uses the Transformer and meter: [[M0]].');
    const { run, chat, put, upsert, onPreview, onCommit } = scenario([b, block('b', 'A second paragraph.')]);
    chat.mockImplementation(async (request, _signal, delta) => {
      if (request.taskKind === 'term_extract') return JSON.stringify([
        { term: 'meter', translation: '覆盖' }, { term: 'phantom', translation: '幻影' },
        { term: 'phasor', translation: '相量' }, { term: 'Phasor', translation: '重复' },
      ]);
      const payload = JSON.parse(request.messages[1].content);
      if (payload.source !== b.text) return '第二段。';
      expect(payload.terms[0]).toMatchObject({ term: 'meter', translation: '仪表', locked: true });
      expect(payload.terms).toContainEqual({ term: 'Transformer', translation: 'Transformer', locked: false });
      for (const chunk of ['仪表 [', '[M0', ']', ']。']) delta?.(chunk);
      return '仪表 [[M0]]。';
    });
    await runSectionTranslation(run);
    expect(chat.mock.calls.filter(([r]) => r.taskKind === 'term_extract')).toHaveLength(1);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ paperHash: 'paper', term: 'phasor', origin: 'llm', locked: false }));
    const previews = onPreview.mock.calls.map(([, text]) => text).filter(text => typeof text === 'string');
    expect(previews.some(text => text.includes('['))).toBe(false);
    expect(previews).toContain('仪表 x + y。');
    expect(new Set(put.mock.calls.map(([, fingerprint]) => fingerprint)).size).toBe(1);
    expect(onCommit.mock.calls[0][1]).toMatchObject({ translatedText: '仪表 x + y。', encodedText: '仪表 [[M0]]。', stage: 'draft' });
  });

  it('backfills the last two context pairs from cache on targeted retries and only retranslates the selected block', async () => {
    const blocks = ['one', 'two', 'three', 'four'].map((id, i) => block(id, 'Sentence ' + (i + 1) + '.'));
    const { run, chat, put } = scenario(blocks);
    chat.mockImplementation(async r => r.taskKind === 'batch_translate' ? '译 ' + JSON.parse(r.messages[1].content).source : '[]');
    await runSectionTranslation(run);
    chat.mockClear();
    put.mockClear();
    await runSectionTranslation({ ...run, force: b => b.id === 'four' });
    const translated = chat.mock.calls.filter(([r]) => r.taskKind === 'batch_translate');
    expect(translated).toHaveLength(1);
    expect(JSON.parse(translated[0][0].messages[1].content)).toMatchObject({
      source: 'Sentence 4.', context: [
        { source: 'Sentence 2.', target: '译 Sentence 2.' }, { source: 'Sentence 3.', target: '译 Sentence 3.' },
      ],
    });
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][2][0].blockHash).toBe('four');
  });

  it('runs independent sections concurrently while a pending SQLite commit holds its own section cursor', async () => {
    const blocks = [block('a', '1. Introduction'), block('b', 'First section body.'), block('c', '2. Methods', 2), block('d', 'Second section body.', 2)];
    const { run, put, chat, onCommit } = scenario(blocks);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const persist = put.getMockImplementation()!;
    put.mockImplementation(async (...args) => {
      if (args[2][0].blockHash === 'a') await gate;
      return persist(...args);
    });
    const result = runSectionTranslation(run);
    try {
      await vi.waitFor(() => expect(onCommit.mock.calls.map(([b]) => b.id)).toContain('d'));
      const payloads = chat.mock.calls.filter(([r]) => r.taskKind === 'batch_translate').map(([r]) => JSON.parse(r.messages[1].content));
      expect(payloads.map(p => p.source)).not.toContain('First section body.');
      expect(payloads.find(p => p.source === 'Second section body.').context).toEqual([{ source: '2. Methods', target: '初稿' }]);
    } finally {
      release();
      await result;
    }
    expect(onCommit.mock.calls.map(([b]) => b.id)).toEqual(['c', 'd', 'a', 'b']);
  });

  it('propagates a failed draft write before scheduling the next paragraph', async () => {
    const { run, put, chat, onCommit, polish } = scenario([block('a', 'First.'), block('b', 'Second.')]);
    put.mockRejectedValueOnce(new Error('SQLite disk full'));
    await expect(runSectionTranslation(run)).rejects.toThrow('SQLite disk full');
    expect(chat.mock.calls.filter(([r]) => r.taskKind === 'batch_translate')).toHaveLength(1);
    expect(onCommit).not.toHaveBeenCalled();
    expect(polish).not.toHaveBeenCalled();
  });

  it('rejects incomplete final anchors even when partial stream deltas have already arrived', async () => {
    const { run, put, chat, onCommit } = scenario([block('a', 'Proof [[M0]].')]);
    chat.mockImplementation(async (r, _s, delta) => {
      if (r.taskKind === 'term_extract') return '[]';
      delta?.('结论 [[M');
      return '结论 [[M0]';
    });
    await expect(runSectionTranslation(run)).rejects.toThrow(/anchor/i);
    expect(put).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it.each([true, false])('applies fast minimal patches against committed revisions and reloads fresh data on conflict (applied=%s)', async applied => {
    const { run, chat, polish, get, onCommit, records } = scenario([block('a', 'The meter [[M0]].'), block('b', 'Second.')]);
    run.profile = { ...run.profile, polishMode: 'fast' };
    chat.mockImplementation(async r => {
      if (r.taskKind === 'section_polish') {
        expect(r.polishMode).toBe('fast');
        expect(r.priority).toBeLessThan(80);
        expect(Object.keys(records)).toEqual(['a', 'b']);
        return JSON.stringify([{ blockHash: 'a', text: '改进的仪表 [[M0]]' }]);
      }
      if (r.taskKind === 'term_extract') return '[]';
      return JSON.parse(r.messages[1].content).source.includes('meter') ? '仪表 [[M0]]' : '第二段';
    });
    polish.mockImplementation(async (_, fingerprint, entries) => {
      expect(entries.map(e => [e.blockHash, e.baseHash])).toEqual([['a', '1'], ['b', '2']]);
      expect(entries[0]).toMatchObject({ encodedText: '改进的仪表 [[M0]]', translatedText: '改进的仪表 x + y' });
      expect(entries[1].translatedText).toBe('第二段');
      expect(fingerprint).toBe(records.a.glossaryFingerprint);
      if (!applied) records.a = { ...records.a, baseHash: 'next', translatedText: '更新的仪表 x + y', encodedText: '更新的仪表 [[M0]]' };
      return applied;
    });
    await runSectionTranslation(run);
    expect(get).toHaveBeenCalledTimes(applied ? 1 : 2);
    const final = onCommit.mock.calls.filter(([b]) => b.id === 'a').at(-1)![1];
    expect(final).toMatchObject(applied ? { stage: 'polished', translatedText: '改进的仪表 x + y' } :
      { stage: 'draft', baseHash: 'next', translatedText: '更新的仪表 x + y' });
  });

  it.each(['错误译名 [[M0]]', '仪表', '仪表 [[M0]] [[M0]]'])('rejects invalid polish atomically with drafts intact (%s)', async patch => {
    const { run, chat, polish, onCommit } = scenario([block('a', 'The meter [[M0]].')]);
    run.profile.polishMode = 'fast';
    chat.mockImplementation(async r => r.taskKind === 'section_polish' ? JSON.stringify([{ blockHash: 'a', text: patch }]) :
      r.taskKind === 'term_extract' ? '[]' : '仪表 [[M0]]');
    await expect(runSectionTranslation(run)).rejects.toThrow(/anchor|locked/i);
    expect(polish).not.toHaveBeenCalled();
    expect(onCommit.mock.calls.map(([, r]) => r.stage)).toEqual(['draft']);
  });
});
