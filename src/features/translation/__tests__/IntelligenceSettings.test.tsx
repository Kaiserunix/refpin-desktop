// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setLocale } from '../../../i18n';
import { AskLibraryPanel } from '../../overlays/AskLibraryPanel';
import { IntelligenceSettings } from '../IntelligenceSettings';
import { desktopAdapter as api } from '../../../platform/desktopAdapter';
import type { SchedulerConfig } from '../../../domain/intelligence';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  setLocale('en');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});
function button(label: string) {
  const node = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(label));
  if (!node) throw new Error('Missing button ' + label);
  return node;
}
it('returns exact citation metadata when a scoped Ask My Library result is opened', async () => {
  const citation = {
    paperHash: 'paper',
    paperTitle: 'Demo',
    pageNumber: 4,
    assetId: 'fig-2',
    assetLabel: 'Fig. 2',
    excerpt: 'Relevant passage',
    score: 0.04,
  };
  const ask = vi.spyOn(api, 'ragAsk').mockResolvedValue({ citations: [citation], answer: null });
  const jump = vi.fn();
  await act(async () => root.render(<AskLibraryPanel paperHash="paper" onJump={jump} onClose={vi.fn()} />));
  const question = container.querySelector('input[required]') as HTMLInputElement;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(question, 'binding');
    question.dispatchEvent(new Event('input', { bubbles: true }));
    (container.querySelector('input[type=checkbox]') as HTMLInputElement).click();
  });
  await act(async () => button('Find evidence').click());
  expect(ask).toHaveBeenCalledWith('binding', expect.any(String), undefined, ['paper']);
  act(() => button('Fig. 2').click());
  expect(jump).toHaveBeenCalledWith(citation);
});
it('shows ledger totals, offline recovery, safe updater status and the exported file path', async () => {
  const config: SchedulerConfig = {
    fastModel: 'fast',
    strongModel: 'strong',
    rpm: 30,
    tpm: 6000,
    inputUsdPerMillion: 1,
    outputUsdPerMillion: 2,
    embeddings: { provider: 'local', endpoint: 'http://localhost:11434', model: 'mock' },
  };
  const totals = { promptTokens: 13, completionTokens: 5, estimatedCostUsd: 0.002 };
  vi.spyOn(api, 'usageSummary').mockResolvedValue({
    total: totals,
    today: totals,
    perModel: { strong: totals },
  });
  vi.spyOn(api, 'watchScheduler').mockResolvedValue(vi.fn());
  vi.spyOn(api, 'schedulerStatus').mockResolvedValue({ paused: false, offline: true, queued: 1, running: 0 });
  const resume = vi.spyOn(api, 'schedulerResume').mockResolvedValue();
  vi.spyOn(api, 'updaterCheck').mockResolvedValue({ status: 'not_configured', currentVersion: '0.2.0' });
  vi.spyOn(api, 'exportDiagnostics').mockResolvedValue({ path: 'diagnostics/report.json', summary: {} });
  await act(async () => root.render(<IntelligenceSettings config={config} change={vi.fn()} />));
  expect(container.textContent).toContain('0.002000');
  expect(container.textContent).toContain('Paused while offline');
  await act(async () => button('Resume queue').click());
  expect(resume).toHaveBeenCalledOnce();
  await act(async () => button('Check for updates').click());
  expect(container.textContent).toContain('Release signing key has not been configured');
  await act(async () => button('Export redacted diagnostic bundle').click());
  expect(container.textContent).toContain('diagnostics/report.json');
});

it('separates AI controls from app maintenance sections cleanly', async () => {
  const config: SchedulerConfig = {
    fastModel: 'fast',
    strongModel: 'strong',
    rpm: 30,
    tpm: 6000,
    inputUsdPerMillion: 1,
    outputUsdPerMillion: 2,
    embeddings: { provider: 'local', endpoint: 'http://localhost:11434', model: 'mock' },
  };
  vi.spyOn(api, 'usageSummary').mockResolvedValue({
    total: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 },
    today: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 },
    perModel: {},
  });
  vi.spyOn(api, 'watchScheduler').mockResolvedValue(vi.fn());
  vi.spyOn(api, 'schedulerStatus').mockResolvedValue({ paused: false, offline: false, queued: 0, running: 0 });

  await act(async () => root.render(<IntelligenceSettings sections="ai" config={config} change={vi.fn()} />));
  expect(container.textContent).not.toContain('Check for updates');
  expect(container.textContent).toContain('Pause queue');

  await act(async () => root.render(<IntelligenceSettings sections="maintenance" config={null} change={vi.fn()} />));
  expect(container.textContent).toContain('Check for updates');
  expect(container.textContent).not.toContain('Pause queue');
});
