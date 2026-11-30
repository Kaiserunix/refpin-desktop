// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { openPdfFromPath } from '../paperSession';
import { useTabsStore } from '../../state/tabsStore';
import { desktopAdapter } from '../../platform/desktopAdapter';
import { loadReaderPdf } from '../../engine/pdfLoader';

vi.mock('../../engine/pdfLoader', async importOriginal => ({
  ...await importOriginal<typeof import('../../engine/pdfLoader')>(), loadReaderPdf: vi.fn(),
}));
afterEach(() => {
  useTabsStore.setState({tabs: [], activeTabId: null});
  vi.restoreAllMocks();
});
it('closing during the disk read prevents PDF loading and paper writes', async () => {
  let finish!: (value: Awaited<ReturnType<typeof desktopAdapter.readPdfForReader>>) => void;
  vi.spyOn(desktopAdapter, 'readPdfForReader').mockImplementation(() => new Promise(resolve => {finish=resolve;}));
  const persist=vi.spyOn(desktopAdapter,'upsertPaper');
  const opening=openPdfFromPath('C:/papers/reading.pdf');
  const tab=useTabsStore.getState().tabs[0];
  useTabsStore.getState().closeTab(tab.id);
  expect(tab.jobController!.signal.aborted).toBe(true);
  finish({bytes:new Uint8Array(2),paperHash:'v2-test'});
  await opening;
  expect(loadReaderPdf).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
});
it('closeOtherTabs aborts and destroys closed tabs while retaining shared paper jobs', () => {
  const store=useTabsStore.getState();
  const ids=['first','second','third'].map(fileName=>store.createTab({fileName}));
  const docs=ids.map(()=>({destroy: vi.fn().mockResolvedValue(undefined)}));
  useTabsStore.setState(({tabs})=>({tabs:tabs.map((tab,i)=>({...tab,paperHash:i<2?'shared':'other',pdfDoc:docs[i] as unknown as typeof tab.pdfDoc}))}));
  const old=useTabsStore.getState().tabs;
  const cancel=vi.spyOn(desktopAdapter,'schedulerCancelPaper').mockResolvedValue(undefined);
  vi.spyOn(desktopAdapter,'cancelLayoutParse').mockResolvedValue(undefined);
  store.closeOtherTabs(ids[0]);
  expect(old.map(tab=>tab.jobController!.signal.aborted)).toEqual([false,true,true]);
  expect(docs.map(doc=>doc.destroy.mock.calls.length)).toEqual([0,1,1]);
  expect(cancel.mock.calls).toEqual([['other']]);
});
