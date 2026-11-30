const controllers = new Map<string, AbortController>();

export function abortTabJob(tabId: string) {
  controllers.get(tabId)?.abort();
  controllers.delete(tabId);
}

export function beginTabJob(tabId: string): AbortSignal {
  abortTabJob(tabId);
  const controller = new AbortController();
  controllers.set(tabId, controller);
  return controller.signal;
}
