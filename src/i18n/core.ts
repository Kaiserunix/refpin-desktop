import { en } from './locales/en';
import { zh } from './locales/zh';
import type { DisplayMessage, Locale, LocalizedMessage, MessageArgs, MessageKey } from './types';

export const LOCALE_KEY = 'refpin.locale.v1';
const catalogs = { en, 'zh-CN': zh };
const listeners = new Set<() => void>();

function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'zh-CN';
}

function browserLocale(): Locale {
  const language = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  return /^zh/i.test(language) ? 'zh-CN' : 'en';
}

function loadInitialLocale(): Locale {
  try {
    const saved = globalThis.localStorage?.getItem(LOCALE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    // Ignore localStorage unavailability
  }
  return browserLocale();
}

let locale: Locale = loadInitialLocale();

function publish(next: Locale) {
  if (next === locale) return;
  locale = next;
  listeners.forEach((listener) => listener());
}

export const getLocale = (): Locale => locale;

export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setLocale(next: Locale): void {
  publish(next);
  try {
    globalThis.localStorage?.setItem(LOCALE_KEY, next);
  } catch {
    // Keep in-memory locale
  }
}

export const localeReady = Promise.resolve();

export function message<K extends MessageKey>(key: K, ...args: MessageArgs<K>): LocalizedMessage {
  return { key, params: args[0] };
}

export function formatMessage(value: DisplayMessage | null | undefined): string {
  if (typeof value === 'string') return value;
  if (!value) return '';
  const template: string = catalogs[locale][value.key];
  const { params } = value;
  const text = params
    ? template.replace(/\{(\w+)\}/g, (token, name: string) =>
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : token,
      )
    : template;
  return value.detail ? `${text} ${value.detail}` : text;
}

export function t<K extends MessageKey>(key: K, ...args: MessageArgs<K>): string {
  return formatMessage(message(key, ...args));
}

export class LocalizedError extends Error {
  constructor(readonly uiMessage: LocalizedMessage) {
    super(formatMessage(uiMessage));
  }
}

export function describeError(error: unknown, fallback: LocalizedMessage): LocalizedMessage {
  if (error instanceof LocalizedError) return error.uiMessage;
  return error instanceof Error ? { ...fallback, detail: error.message } : fallback;
}
