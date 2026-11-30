import { useTabsStore } from '../state/tabsStore';

export function tabJobSignal(tabId: string): AbortSignal {
  return useTabsStore.getState().tabs.find(tab => tab.id === tabId)?.jobController?.signal
    ?? AbortSignal.abort();
}

export function abortTabJob(tabId: string) {
  useTabsStore.getState().tabs.find(tab => tab.id === tabId)?.jobController?.abort();
}
