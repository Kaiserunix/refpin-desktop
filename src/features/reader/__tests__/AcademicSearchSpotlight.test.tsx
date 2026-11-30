// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { LandingView } from '../LandingView';
import { TranslateSettingsDialog } from '../../translation/TranslateSettingsDialog';
import { desktopAdapter } from '../../../platform/desktopAdapter';
import { usePreferencesStore } from '../../../state/preferencesStore';
import { DEFAULT_ACADEMIC_SEARCH_CONFIG } from '../../../domain/desktop';
import {
  buildGoogleScholarUrl,
  buildInstitutionalAccessUrl,
  extractScholarDoi,
  formatCitationCount,
  isStrictDoiInput,
  isValidEzproxyPrefix,
} from '../../../services/academicSearchUtils';
import { setLocale } from '../../../i18n/core';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(node: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(node);
  });
  return {
    container,
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function flushTimers(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('academicSearchUtils', () => {
  it('detects strict DOIs and normalizes URLs cleanly', () => {
    expect(isStrictDoiInput('10.1103/PhysRevLett.116.061102')).toBe(true);
    expect(isStrictDoiInput('https://doi.org/10.1109/CVPR.2016.90')).toBe(true);
    expect(isStrictDoiInput('attention is all you need')).toBe(false);
    expect(extractScholarDoi('DOI: 10.1145/3292500.3330701.')).toBe('10.1145/3292500.3330701');
  });

  it('builds safe institutional EZproxy URLs and rejects non-https prefixes', () => {
    expect(isValidEzproxyPrefix('')).toBe(true);
    expect(isValidEzproxyPrefix('https://ezproxy.mit.edu/login?url=')).toBe(true);
    expect(isValidEzproxyPrefix('http://insecure.proxy/login?url=')).toBe(false);
    expect(isValidEzproxyPrefix('javascript:alert(1)')).toBe(false);

    expect(
      buildInstitutionalAccessUrl(
        'https://ieeexplore.ieee.org/document/7780459',
        'https://ezproxy.mit.edu/login?url=',
      ),
    ).toBe('https://ezproxy.mit.edu/login?url=https://ieeexplore.ieee.org/document/7780459');

    expect(
      buildInstitutionalAccessUrl(
        'https://ieeexplore.ieee.org/document/7780459',
        'https://ezproxy.mit.edu/login?qurl=',
      ),
    ).toBe(
      'https://ezproxy.mit.edu/login?qurl=https%3A%2F%2Fieeexplore.ieee.org%2Fdocument%2F7780459',
    );

    expect(
      buildInstitutionalAccessUrl(
        'https://ieeexplore.ieee.org/document/7780459',
        'http://evil.local/login?url=',
      ),
    ).toBe('https://ieeexplore.ieee.org/document/7780459');

    expect(buildGoogleScholarUrl('Attention Is All You Need')).toBe(
      'https://scholar.google.com/scholar?q=Attention%20Is%20All%20You%20Need',
    );
    expect(formatCitationCount(142831, 'zh')).toBe('14.3万');
    expect(formatCitationCount(142831, 'en')).toBe('142.8k');
  });
});

describe('LandingView Spotlight Academic Search & Settings', () => {
  beforeEach(() => {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function showModal() {
        this.setAttribute('open', '');
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function close() {
        this.removeAttribute('open');
      };
    }
    setLocale('zh-CN');
    usePreferencesStore.setState({
      academicSearchConfig: { ...DEFAULT_ACADEMIC_SEARCH_CONFIG, enabled: true },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('runs concurrent local FTS + online scholar search, auto-switches to online when local is empty, and opens OA PDF with preferred title', async () => {
    vi.useFakeTimers();
    vi.spyOn(desktopAdapter, 'searchLibrary').mockResolvedValue([]);
    const searchScholarSpy = vi.spyOn(desktopAdapter, 'searchScholar').mockResolvedValue({
      query: 'attention is all you need',
      mode: 'keywords',
      fromCache: false,
      elapsedMs: 120,
      sourceStatuses: [
        { source: 'openalex', ok: true, hitCount: 1, rateLimited: false },
        { source: 'semantic_scholar', ok: true, hitCount: 1, rateLimited: false },
        { source: 'arxiv', ok: true, hitCount: 1, rateLimited: false },
      ],
      hits: [
        {
          id: 'doi:10.48550/arxiv.1706.03762',
          title: 'Attention Is All You Need',
          authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar'],
          year: 2017,
          venue: 'NeurIPS',
          citedByCount: 142000,
          doi: '10.48550/arxiv.1706.03762',
          arxivId: '1706.03762',
          openAccessPdfUrl: 'https://arxiv.org/pdf/1706.03762.pdf',
          landingUrl: 'https://arxiv.org/abs/1706.03762',
          bibtex: '@article{vaswani2017attention}',
          sources: ['openalex', 'semantic_scholar', 'arxiv'],
          relevanceScore: 98.4,
        },
      ],
    });
    const onOpenRemote = vi.fn().mockResolvedValue('tab-1');

    const { container, unmount } = mount(
      <LandingView
        recent={[]}
        onPickLocal={vi.fn()}
        onDropFile={vi.fn()}
        onOpenSample={vi.fn()}
        onOpenRecent={vi.fn()}
        onDeleteRecent={vi.fn()}
        onOpenRemote={onOpenRemote}
      />,
    );

    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    setInputValue(input, 'attention is all you need');

    await flushTimers(500);

    expect(searchScholarSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'attention is all you need',
        mode: 'keywords',
        sort: 'relevance',
      }),
    );
    expect(container.textContent).toContain('Attention Is All You Need');
    expect(container.textContent).toContain('被引 14.2万');

    const openBtn = container.querySelector(
      'button[aria-label="打开 PDF: Attention Is All You Need"]',
    ) as HTMLButtonElement;
    expect(openBtn).toBeTruthy();
    await act(async () => {
      openBtn.click();
      await Promise.resolve();
    });

    expect(onOpenRemote).toHaveBeenCalledWith(
      'https://arxiv.org/pdf/1706.03762.pdf',
      'Attention Is All You Need',
      {doi:'10.48550/arxiv.1706.03762',arxivId:'1706.03762'},
    );
    unmount();
  });

  it('routes strict DOI input directly to online DOI mode and reveals EZproxy handoff when Unpaywall confirms no OA', async () => {
    vi.useFakeTimers();
    usePreferencesStore.setState({
      academicSearchConfig: {
        ...DEFAULT_ACADEMIC_SEARCH_CONFIG,
        enabled: true,
        ezproxyPrefix: 'https://ezproxy.example.edu/login?url=',
      },
    });
    vi.spyOn(desktopAdapter, 'searchScholar').mockResolvedValue({
      query: '10.1109/cvpr.2016.90',
      mode: 'doi',
      fromCache: false,
      elapsedMs: 90,
      sourceStatuses: [{ source: 'crossref', ok: true, hitCount: 1, rateLimited: false }],
      hits: [
        {
          id: 'doi:10.1109/cvpr.2016.90',
          title: 'Deep Residual Learning for Image Recognition',
          authors: ['Kaiming He'],
          year: 2016,
          venue: 'CVPR',
          citedByCount: 210000,
          doi: '10.1109/cvpr.2016.90',
          landingUrl: 'https://ieeexplore.ieee.org/document/7780459',
          bibtex: '@article{he2016deep}',
          sources: ['crossref'],
          relevanceScore: 100,
        },
      ],
    });
    const resolveOaSpy = vi.spyOn(desktopAdapter, 'resolveScholarOa').mockResolvedValue({
      doi: '10.1109/cvpr.2016.90',
      openAccessPdfUrl: null,
      landingUrl: 'https://ieeexplore.ieee.org/document/7780459',
      source: null,
      isOa: false,
      fromCache: false,
    });
    const openExternalSpy = vi.spyOn(desktopAdapter, 'openExternalUrl').mockResolvedValue();

    const { container, unmount } = mount(
      <LandingView
        recent={[]}
        onPickLocal={vi.fn()}
        onDropFile={vi.fn()}
        onOpenSample={vi.fn()}
        onOpenRecent={vi.fn()}
        onDeleteRecent={vi.fn()}
        onOpenRemote={vi.fn().mockResolvedValue('tab-1')}
      />,
    );

    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    setInputValue(input, 'https://doi.org/10.1109/CVPR.2016.90');
    await flushTimers(260);

    expect(container.textContent).toContain('Deep Residual Learning for Image Recognition');

    const findOaBtn = container.querySelector(
      'button[aria-label="查找 OA: Deep Residual Learning for Image Recognition"]',
    ) as HTMLButtonElement;
    expect(findOaBtn).toBeTruthy();
    await act(async () => {
      findOaBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(resolveOaSpy).toHaveBeenCalledWith('10.1109/cvpr.2016.90', undefined);

    const proxyBtn = container.querySelector(
      'button[aria-label="机构通道: Deep Residual Learning for Image Recognition"]',
    ) as HTMLButtonElement;
    expect(proxyBtn).toBeTruthy();
    await act(async () => {
      proxyBtn.click();
      await Promise.resolve();
    });

    expect(openExternalSpy).toHaveBeenCalledWith(
      'https://ezproxy.example.edu/login?url=https://ieeexplore.ieee.org/document/7780459',
    );
    unmount();
  });

  it('blocks premature submit during IME composition (keyCode 229)', async () => {
    vi.useFakeTimers();
    vi.spyOn(desktopAdapter, 'searchLibrary').mockResolvedValue([]);
    vi.spyOn(desktopAdapter, 'searchScholar').mockResolvedValue({
      query: '注意力',
      mode: 'keywords',
      fromCache: false,
      elapsedMs: 50,
      sourceStatuses: [{ source: 'openalex', ok: true, hitCount: 1, rateLimited: false }],
      hits: [
        {
          id: 'doi:10.48550/arxiv.1706.03762',
          title: 'Attention Is All You Need',
          authors: ['Ashish Vaswani'],
          year: 2017,
          openAccessPdfUrl: 'https://arxiv.org/pdf/1706.03762.pdf',
          bibtex: '@article{a}',
          sources: ['openalex'],
          relevanceScore: 90,
        },
      ],
    });
    const onOpenRemote = vi.fn().mockResolvedValue('tab-1');

    const { container, unmount } = mount(
      <LandingView
        recent={[]}
        onPickLocal={vi.fn()}
        onDropFile={vi.fn()}
        onOpenSample={vi.fn()}
        onOpenRecent={vi.fn()}
        onDeleteRecent={vi.fn()}
        onOpenRemote={onOpenRemote}
      />,
    );

    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    setInputValue(input, '注意力');
    await flushTimers(500);

    const imeEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(imeEvent, 'keyCode', { value: 229 });
    act(() => {
      input.dispatchEvent(imeEvent);
    });
    expect(imeEvent.defaultPrevented).toBe(true);
    expect(onOpenRemote).not.toHaveBeenCalled();
    unmount();
  });

  it('validates and saves Academic Search settings including HTTPS-only EZproxy prefix', async () => {
    vi.spyOn(desktopAdapter, 'getJson').mockResolvedValue({
      status: 200,
      ok: false,
      data: null,
      body: '',
    });
    const onClose = vi.fn();
    const { container, unmount } = mount(
      <TranslateSettingsDialog open={true} onClose={onClose} initialTab="search" />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const ezproxyInput = container.querySelector('input[name="ezproxyPrefix"]') as HTMLInputElement;
    expect(ezproxyInput).toBeTruthy();
    setInputValue(ezproxyInput, 'http://bad-proxy.edu/login?url=');

    const saveBtn = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    setInputValue(ezproxyInput, 'https://ezproxy.uni.edu/login?url=');
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalled();
    expect(usePreferencesStore.getState().academicSearchConfig.ezproxyPrefix).toBe(
      'https://ezproxy.uni.edu/login?url=',
    );
    unmount();
  });
});
