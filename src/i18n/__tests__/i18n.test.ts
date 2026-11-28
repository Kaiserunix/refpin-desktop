import { afterEach, describe, expect, it, vi } from 'vitest';
import { en } from '../locales/en';
import { zh } from '../locales/zh';
import type { MessageKey } from '../types';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('RefPin Desktop i18n', () => {
  it('ships identical keys and interpolation tokens in en and zh catalogs', () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    const tokens = (value: string) => value.match(/\{\w+\}/g)?.sort() ?? [];
    for (const key of Object.keys(en) as MessageKey[]) {
      expect(zh[key].trim(), key).not.toBe('');
      expect(tokens(zh[key]), key).toEqual(tokens(en[key]));
    }
  });

  it('prefers saved locale and formats interpolated messages cleanly', async () => {
    vi.stubGlobal('navigator', { language: 'zh-TW' });
    const localStorage = { getItem: vi.fn(() => 'en'), setItem: vi.fn() };
    vi.stubGlobal('localStorage', localStorage);
    const { LOCALE_KEY, getLocale, setLocale, t } = await import('../index');
    expect(getLocale()).toBe('en');
    expect(t('reader.pageOf', { page: 2, total: 14 })).toBe('p. 2 / 14');
    setLocale('zh-CN');
    expect(localStorage.setItem).toHaveBeenCalledWith(LOCALE_KEY, 'zh-CN');
    expect(t('reader.pageOf', { page: 2, total: 14 })).toBe('第 2 / 14 页');
  });

  it('relabels sample metadata and generated pin titles without mutating custom titles', async () => {
    const { formatMessage, message, setLocale } = await import('../core');
    const { pinTitle } = await import('../pinTitle');
    const { getSampleById } = await import('../../config/samples');
    const sample = getSampleById('sample-zh')!;
    const pin = { id: 'snip-1', kind: 'snip' as const, pageNumber: 3, title: 'Custom name', createdAt: 0 };
    const savedNotice = JSON.parse(JSON.stringify(message('reader.httpError', { status: 404 })));

    setLocale('en');
    expect(sample.title).toBe(en['sample.chineseTitle']);
    expect(formatMessage(savedNotice)).toContain('Couldn’t load');

    setLocale('zh-CN');
    expect(sample.title).toBe(zh['sample.chineseTitle']);
    expect(formatMessage(savedNotice)).toBe('PDF 加载失败（HTTP 404）');
    expect(pinTitle({ ...pin, automaticTitle: true })).toBe('自由框选 · 第 3 页');
    expect(pinTitle(pin)).toBe('Custom name');
  });
});
