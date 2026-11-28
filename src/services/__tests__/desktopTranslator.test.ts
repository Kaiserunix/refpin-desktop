import { describe, expect, it } from 'vitest';
import {
  buildCompletionsEndpoint,
  buildGlossaryAnchorLines,
  hashBlockText,
  providerCacheKey,
} from '../desktopTranslator';
import { DEFAULT_TRANSLATE_PROFILE } from '../../domain/desktop';

describe('desktopTranslator utilities', () => {
  it('produces deterministic 64-bit hex hashes invariant to PDF ligatures and whitespace', () => {
    const a = hashBlockText('ef\uFB01cient   attention\nmechanism');
    const b = hashBlockText('efficient attention mechanism');
    expect(a).toHaveLength(16);
    expect(a).toBe(b);
  });

  it('normalizes OpenAI-compatible chat completions endpoints', () => {
    expect(buildCompletionsEndpoint('https://api.deepseek.com/v1/')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    );
    expect(buildCompletionsEndpoint('http://127.0.0.1:11434/v1/chat/completions')).toBe(
      'http://127.0.0.1:11434/v1/chat/completions',
    );
    expect(() => buildCompletionsEndpoint('file:///etc/passwd')).toThrow();
  });

  it('extracts only relevant glossary entries appearing in the current translation batch', () => {
    const glossary = {
      MHA: {
        term: 'MHA',
        expansion: 'Multi-Head Attention',
        contextSentence: 'We use Multi-Head Attention (MHA).',
        definedPage: 1,
        definedRect: { x: 0, y: 0, width: 0.1, height: 0.02 },
        kind: 'acronym' as const,
      },
      FFN: {
        term: 'FFN',
        expansion: 'Feed-Forward Network',
        contextSentence: 'Position-wise FFN.',
        definedPage: 2,
        definedRect: { x: 0, y: 0, width: 0.1, height: 0.02 },
        kind: 'acronym' as const,
      },
    };
    const anchor = buildGlossaryAnchorLines(['Each layer applies MHA with residual connections.'], glossary);
    expect(anchor).toContain('MHA: Multi-Head Attention');
    expect(anchor).not.toContain('FFN');
  });

  it('derives stable provider cache keys without trailing slashes', () => {
    expect(
      providerCacheKey({
        ...DEFAULT_TRANSLATE_PROFILE,
        apiBaseUrl: 'https://api.deepseek.com/v1///',
      }),
    ).toBe('https://api.deepseek.com/v1');
  });
});
