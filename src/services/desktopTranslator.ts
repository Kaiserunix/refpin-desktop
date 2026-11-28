import type { GlossaryEntry } from '../types/paper';
import type { TranslateProfile } from '../domain/desktop';
import { desktopAdapter } from '../platform/desktopAdapter';
import { normalizePdfGlyphs } from '../utils/textCleanup';

export function sanitizeTranslationText(raw: string): string {
  return normalizePdfGlyphs(raw)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uE000-\uF8FF\uFFFD]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Deterministic FNV-1a 64-bit hex hash for SQLite paragraph cache keys. */
export function hashBlockText(text: string): string {
  const normalized = sanitizeTranslationText(text);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildCompletionsEndpoint(apiBaseUrl: string): string {
  const url = new URL(apiBaseUrl.trim());
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only http:// or https:// endpoints are supported.');
  }
  const trimmedPath = url.pathname.replace(/\/+$/, '');
  url.pathname = trimmedPath.endsWith('/chat/completions')
    ? trimmedPath
    : `${trimmedPath}/chat/completions`;
  return url.toString();
}

export function providerCacheKey(profile: TranslateProfile): string {
  try {
    const url = new URL(profile.apiBaseUrl.trim());
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return profile.apiBaseUrl.trim();
  }
}

export function buildGlossaryAnchorLines(
  texts: string[],
  glossaryMap: Record<string, GlossaryEntry>,
): string {
  const joined = texts.join(' ');
  const relevant: string[] = [];
  for (const entry of Object.values(glossaryMap)) {
    if (relevant.length >= 16) break;
    if (entry.term.length >= 2 && joined.includes(entry.term)) {
      relevant.push(`- ${entry.term}: ${entry.expansion}`);
    }
  }
  return relevant.join('\n');
}

export async function translateBatchViaLlm(
  texts: string[],
  profile: TranslateProfile,
  context?: { paperTitle?: string; glossaryMap?: Record<string, GlossaryEntry> },
): Promise<string[]> {
  if (!profile.apiBaseUrl.trim() || !profile.model.trim()) {
    throw new Error('Please configure API endpoint and model first.');
  }
  const endpoint = buildCompletionsEndpoint(profile.apiBaseUrl);
  const targetName = profile.targetLang === 'zh-CN' ? 'Simplified Chinese' : 'English';
  const glossaryNotes =
    profile.useGlossaryPrompt && context?.glossaryMap
      ? buildGlossaryAnchorLines(texts, context.glossaryMap)
      : '';

  const systemParts = [
    `You are a precise academic paper translator. Translate each string in the input JSON array into fluent, scholarly ${targetName}.`,
    'Preserve citation markers like [14], (Vaswani et al., 2017), Fig. 2, Table 1, Eq. (3), mathematical symbols, and inline variables verbatim.',
    'Return ONLY a valid JSON array of strings with the exact same length and order. No markdown fences or commentary.',
  ];
  if (context?.paperTitle) {
    systemParts.push(`Paper title for domain context: ${context.paperTitle}`);
  }
  if (glossaryNotes) {
    systemParts.push(
      `Terminology defined in this paper (keep acronyms/terms consistent):\n${glossaryNotes}`,
    );
  }

  const headers: Record<string, string> = {};
  if (profile.apiKey.trim()) {
    headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
  }

  const reply = await desktopAdapter.postJson(
    endpoint,
    headers,
    {
      model: profile.model.trim(),
      temperature: 0.1,
      messages: [
        { role: 'system', content: systemParts.join('\n') },
        { role: 'user', content: JSON.stringify(texts) },
      ],
    },
    35_000,
  );

  if (!reply.ok) {
    throw new Error(`Translation API returned HTTP ${reply.status}`);
  }

  let data: { choices?: Array<{ message?: { content?: string } }> };
  try {
    data = JSON.parse(reply.body);
  } catch {
    throw new Error('Invalid JSON response from translation endpoint.');
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('Empty translation response.');
  }
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (texts.length === 1 && cleaned && !/^[\[{"`]/.test(cleaned)) {
    return [cleaned];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('Model did not return a valid JSON array.');
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== texts.length ||
    parsed.some((entry) => typeof entry !== 'string' || !entry.trim())
  ) {
    throw new Error('Translation array length mismatch.');
  }
  return parsed.map((entry) => entry.trim());
}

export async function testDesktopTranslation(profile: TranslateProfile): Promise<string> {
  const probe =
    profile.targetLang === 'en'
      ? ['本文提出了一种仅基于注意力机制的序列建模架构。']
      : ['We propose a simple network architecture based solely on attention mechanisms.'];
  const [out] = await translateBatchViaLlm(probe, profile);
  return out;
}
