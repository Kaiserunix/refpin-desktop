const ROMAN_NUMERAL_RE =
  /^(?:XX|XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I)$/;
const CAPTION_RE =
  /^(Figure|FIGURE|Fig\.?|FIG\.?|Table|TABLE|Tab\.?|TAB\.?|图|表)\s*(\d+(?:[.\-–]\d+)?[a-zA-Z]?|(?:XX|XIX|XVIII|XVII|XVI|XV|XIV|XIII|XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I))(?![A-Za-z0-9])(.*)$/;
const PROSE_AFTER_LABEL =
  /^(?:compares?|maps?|measures?|shows?|indicates?|plots?|illustrates?|summarizes?|presents?|lists?|reports?|demonstrates?|depicts?|provides?|gives?|describes?|contains?|displays?|explains?|confirms?|reveals?|highlights?|details?|outlines?|are|is|was|were|can|could|will|would|may|might|has|have|had|does|do|did|in|of|to|and|or|that|which|for|with|from|on|at|by|as|also|then)\b|^(?:显示|展示|说明|给出|列出|所示|中的|为|是|表明|比较|描述|总结)/i;
const CONTINUED_RE = /^(?:[:：.．—–-]\s*)?\((?:continued|cont\.?)\)/i;

/** Recognize a caption label without counting it as a backlink to its own asset. */
export function parseCaptionLabel(text: string) {
  const match = text.trim().match(CAPTION_RE);
  if (!match) return null;
  const [, prefix, number, tail] = match;
  const rest = tail.trim();
  const isRoman = ROMAN_NUMERAL_RE.test(number);
  const isContinued = CONTINUED_RE.test(rest);
  const hasDelimiter = /^[:：.．—–-]/.test(rest);

  // Reject inline parenthetical/punctuated prose references like "Fig. 3) that measures..." or "Fig. 3, right"
  if (/^[)\],;，；]/.test(rest)) return null;

  if (!hasDelimiter && !isContinued) {
    // Strip inline subpanel qualifier like "(middle)" or "(left)" before checking prose verbs
    // so "Fig. 6 (middle) shows the behaviors..." never hijacks Figure 6.
    const restAfterSubpanel = /^\([^)]{1,24}\)\s*/.test(rest)
      ? rest.replace(/^\([^)]{1,24}\)\s*/, '')
      : rest;
    // Roman-numeral captions require a delimiter or standalone header so "Table I in Sec. 2" never matches.
    if (isRoman && rest.length > 0) return null;
    if (PROSE_AFTER_LABEL.test(rest) || PROSE_AFTER_LABEL.test(restAfterSubpanel)) return null;
    // English captions without punctuation must start with an uppercase word or parenthetical, never prose verbs.
    if (/^[A-Za-z]/.test(prefix)) {
      if (/^[a-z]/.test(rest) || (/^\([^)]{1,24}\)\s*/.test(rest) && /^[a-z]/.test(restAfterSubpanel))) {
        return null;
      }
      if (rest.length < 8 && !(isRoman && rest.length === 0)) return null;
    }
  }

  const kind: 'figure' | 'table' = /^(?:图|fig)/i.test(prefix) ? 'figure' : 'table';
  return {
    kind,
    number,
    label: `${kind === 'figure' ? 'Figure' : 'Table'} ${number}`,
    ...(isContinued ? { continued: true as const } : {}),
  };
}

// Inline links and extracted headings must agree on the environment's key,
// even when the printed label is abbreviated or written in Chinese.
const numbered = String.raw`(?:[A-Z]\.\d+|\d+)(?:\.\d+)*`;
const appendix = String.raw`(?:[A-Z]|\d+)(?:\.\d+)*`;
const families = [
  ['alg', 'algorithm', String.raw`\b(?:algorithms?|algs?\.?)|算法`, numbered],
  ['thm', 'theorem', String.raw`\b(?:theorems?|thms?\.?)|定理`, numbered],
  ['lem', 'theorem', String.raw`\b(?:lemmas?|lems?\.?)|引理`, numbered],
  ['prop', 'theorem', String.raw`\b(?:propositions?|props?\.?)|命题`, numbered],
  ['cor', 'theorem', String.raw`\b(?:corollar(?:y|ies)|cors?\.?)|推论`, numbered],
  ['def', 'theorem', String.raw`\b(?:definitions?|defs?\.?)|定义`, numbered],
  ['sec', 'section', String.raw`\b(?:sections?|secs?\.?)|§`, numbered],
  ['app', 'section', String.raw`\b(?:appendix\b|appendices\b|app(?=[.\s])\.?)|附录`, appendix],
] as const;

const patterns = families.map(([prefix, kind, names, number]) => {
  const token = number + String.raw`(?![a-z0-9_]|\.\d)`;
  const more = String.raw`(?:\s*(?:,|，|、|\band\b|&|和)\s*` + token + ')*';
  return { prefix, kind, regex: new RegExp('(?:' + names + ')\\s*(' + token + more + ')', 'gi') };
});
patterns.push({ prefix: 'sec', kind: 'section', regex: new RegExp('第\\s*(' + numbered + ')\\s*节', 'gi') });

export function structuredMentions(text: string) {
  const matches = [];
  for (const { prefix, kind, regex } of patterns) {
    for (const hit of text.matchAll(regex)) {
      const numbers = hit[1].split(/\s*(?:,|，|、|\band\b|&|和)\s*/i);
      matches.push({ start: hit.index!, rawText: hit[0], kind,
        targetKeys: numbers.map(number => prefix + '-' + number.toLowerCase()) });
    }
  }
  return matches;
}

export function parseStructureHeading(text: string) {
  const trimmed = text.trim();
  const first = structuredMentions(trimmed).find(hit => hit.start === 0);
  if (first && first.targetKeys.length === 1) {
    // A standalone link fragment such as "§3.2" can be its own PDF text run.
    // Only a spelled-out heading may claim an asset key.
    if (/^(?:§|(?:algs?|thms?|lems?|props?|cors?|defs?|secs?|app)\b)/i.test(trimmed)) return null;
    const tail = trimmed.slice(first.rawText.length).trim();
    const punctuation = /^[.．:：（(。]/.test(tail);
    const title = /^[A-Z\p{Script=Han}]/u.test(tail) && !/[.!?。！？]$/.test(tail);
    const prose = PROSE_AFTER_LABEL.test(tail) || /^(?:runs?|takes?|requires?|uses?|can|will|and|follows?)\b|^(?:在|中|的|可|将|需要|用于|具有|和)/i.test(tail);
    if (prose || (tail && !punctuation && !title)) return null;
    if (first.kind === 'theorem' && tail && !punctuation && !/^\p{Script=Han}/u.test(trimmed)) return null;
    return { kind: first.kind, key: first.targetKeys[0], label: first.rawText };
  }
  // An unprefixed heading needs both a number/appendix letter and a title.
  const bare = /^(\d{1,2}(?:\.\d+)*|[A-Z](?:\.\d+)*)\.?\s+([A-Z\p{Script=Han}].{0,85})$/u.exec(trimmed);
  if (!bare || /[.!?。！？;；]$/.test(trimmed)) return null;
  const prefix = /^[A-Z]/.test(bare[1]) ? 'app-' : 'sec-';
  return { kind: 'section' as const, key: prefix + bare[1].toLowerCase(), label: trimmed };
}
