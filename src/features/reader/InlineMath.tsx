import { Fragment, memo, useMemo, type ReactNode } from 'react';
import clsx from 'clsx';
import { useI18n } from '../../i18n';

export type InlineMathNode =
  | { type: 'var'; value: string }
  | { type: 'func'; value: string }
  | { type: 'ident'; value: string }
  | { type: 'number'; value: string }
  | { type: 'operator'; value: string }
  | { type: 'delim'; value: string }
  | { type: 'space'; value: string }
  | { type: 'group'; open: string; close: string; children: InlineMathNode[] }
  | {
      type: 'script';
      base: InlineMathNode;
      sub?: InlineMathNode[];
      sup?: InlineMathNode[];
    }
  | {
      type: 'radical';
      radicand: InlineMathNode[];
      index?: InlineMathNode[];
    };

export interface InlineMathProps {
  text: string;
  className?: string;
  interactive?: boolean;
  onSymbolClick?: (symbol: string, anchorEl: HTMLElement) => void;
  ariaLabel?: string;
}

const MAX_PARSE_DEPTH = 16;

/**
 * Upright mathematical functions, named layer operators, and canonical symbols.
 * Rendered with `font-style: normal` per ISO 80000-2 / TeX math typography.
 */
const UPRIGHT_FUNCTIONS = new Set<string>([
  'softmax',
  'Softmax',
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'log',
  'ln',
  'lg',
  'exp',
  'min',
  'max',
  'argmin',
  'argmax',
  'arg',
  'sup',
  'inf',
  'lim',
  'det',
  'dim',
  'ker',
  'deg',
  'gcd',
  'lcm',
  'mod',
  'Pr',
  'Var',
  'Cov',
  'Std',
  'sgn',
  'sign',
  'tr',
  'rank',
  'diag',
  'span',
  'abs',
  'ReLU',
  'GELU',
  'SiLU',
  'Swish',
  'Sigmoid',
  'LayerNorm',
  'BatchNorm',
  'GroupNorm',
  'RMSNorm',
  'Sublayer',
  'Attention',
  'Concat',
  'MultiHead',
  'FFN',
  'PE',
]);

/**
 * 2-letter uppercase acronyms/units that must stay upright intact even before `^` or `_`.
 */
const UPRIGHT_TWO_LETTER_ACRONYMS = new Set<string>([
  'PE',
  'BN',
  'GR',
  'NR',
  'PK',
  'PD',
  'GW',
  'MW',
  'IN',
  'LN',
  'KL',
  'TV',
  'NL',
  'ML',
  'AI',
  'RL',
  'DL',
  'CV',
  'LR',
  'FC',
  'GT',
  'QA',
  'ID',
  'IO',
  'OS',
  'PC',
  'SE',
  'TE',
  'Hz',
]);

/**
 * Common LaTeX commands mapped to Unicode math glyphs.
 */
const LATEX_SYMBOL_MAP: Record<string, { kind: 'var' | 'operator'; value: string }> = {
  alpha: { kind: 'var', value: 'α' },
  beta: { kind: 'var', value: 'β' },
  gamma: { kind: 'var', value: 'γ' },
  delta: { kind: 'var', value: 'δ' },
  epsilon: { kind: 'var', value: 'ε' },
  varepsilon: { kind: 'var', value: 'ε' },
  zeta: { kind: 'var', value: 'ζ' },
  eta: { kind: 'var', value: 'η' },
  theta: { kind: 'var', value: 'θ' },
  vartheta: { kind: 'var', value: 'ϑ' },
  iota: { kind: 'var', value: 'ι' },
  kappa: { kind: 'var', value: 'κ' },
  lambda: { kind: 'var', value: 'λ' },
  mu: { kind: 'var', value: 'μ' },
  nu: { kind: 'var', value: 'ν' },
  xi: { kind: 'var', value: 'ξ' },
  pi: { kind: 'var', value: 'π' },
  rho: { kind: 'var', value: 'ρ' },
  sigma: { kind: 'var', value: 'σ' },
  tau: { kind: 'var', value: 'τ' },
  upsilon: { kind: 'var', value: 'υ' },
  phi: { kind: 'var', value: 'φ' },
  varphi: { kind: 'var', value: 'ϕ' },
  chi: { kind: 'var', value: 'χ' },
  psi: { kind: 'var', value: 'ψ' },
  omega: { kind: 'var', value: 'ω' },
  Gamma: { kind: 'operator', value: 'Γ' },
  Delta: { kind: 'operator', value: 'Δ' },
  Theta: { kind: 'operator', value: 'Θ' },
  Lambda: { kind: 'operator', value: 'Λ' },
  Xi: { kind: 'operator', value: 'Ξ' },
  Pi: { kind: 'operator', value: 'Π' },
  Sigma: { kind: 'operator', value: 'Σ' },
  Phi: { kind: 'operator', value: 'Φ' },
  Psi: { kind: 'operator', value: 'Ψ' },
  Omega: { kind: 'operator', value: 'Ω' },
  sum: { kind: 'operator', value: '∑' },
  prod: { kind: 'operator', value: '∏' },
  int: { kind: 'operator', value: '∫' },
  infty: { kind: 'operator', value: '∞' },
  partial: { kind: 'operator', value: '∂' },
  nabla: { kind: 'operator', value: '∇' },
  times: { kind: 'operator', value: '×' },
  cdot: { kind: 'operator', value: '·' },
  pm: { kind: 'operator', value: '±' },
  mp: { kind: 'operator', value: '∓' },
  leq: { kind: 'operator', value: '≤' },
  le: { kind: 'operator', value: '≤' },
  geq: { kind: 'operator', value: '≥' },
  ge: { kind: 'operator', value: '≥' },
  neq: { kind: 'operator', value: '≠' },
  ne: { kind: 'operator', value: '≠' },
  approx: { kind: 'operator', value: '≈' },
  sim: { kind: 'operator', value: '∼' },
  equiv: { kind: 'operator', value: '≡' },
  in: { kind: 'operator', value: '∈' },
  notin: { kind: 'operator', value: '∉' },
  subset: { kind: 'operator', value: '⊂' },
  subseteq: { kind: 'operator', value: '⊆' },
  forall: { kind: 'operator', value: '∀' },
  exists: { kind: 'operator', value: '∃' },
  to: { kind: 'operator', value: '→' },
  rightarrow: { kind: 'operator', value: '→' },
  leftarrow: { kind: 'operator', value: '←' },
  leftrightarrow: { kind: 'operator', value: '↔' },
  Rightarrow: { kind: 'operator', value: '⇒' },
  odot: { kind: 'operator', value: '⊙' },
  oplus: { kind: 'operator', value: '⊕' },
  otimes: { kind: 'operator', value: '⊗' },
  top: { kind: 'operator', value: '⊤' },
  perp: { kind: 'operator', value: '⊥' },
  ell: { kind: 'var', value: 'ℓ' },
};

const BLACKBOARD_MAP: Record<string, string> = {
  R: 'ℝ',
  N: 'ℕ',
  Z: 'ℤ',
  Q: 'ℚ',
  C: 'ℂ',
  P: 'ℙ',
  E: '𝔼',
};

const LOWERCASE_GREEK_RE = /^[α-ωϵϑϕϖϱςℓ]$/;
const DELIM_CHAR_RE = /^[()[\]{}⟨⟩⌈⌉⌊⌋|‖,;:]$/;
const SPACE_REL_OPERATOR_RE = /^[=∈∉⊂⊆⊃⊇≤≥≠≈≡∼≃≅≲≳∝→←↔⇒⇐⇔↦]$/;
const BINARY_OP_RE = /^[+\-−×·⋅÷±∓⊕⊗]$/;

interface RawToken {
  kind:
    | 'var'
    | 'func'
    | 'ident'
    | 'number'
    | 'operator'
    | 'delim'
    | 'space'
    | 'sub_op'
    | 'sup_op'
    | 'rad_op'
    | 'lbrace'
    | 'rbrace'
    | 'latex_sqrt'
    | 'latex_frac'
    | 'latex_mathbb'
    | 'latex_upright';
  value: string;
}

/**
 * Strips outer `$ ... $` or `\( ... \)` LaTeX delimiters when the entire input is wrapped.
 */
function stripOuterMathDelimiters(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 3 && trimmed.startsWith('$') && trimmed.endsWith('$')) {
    const inner = trimmed.slice(1, -1);
    if (inner.length > 0 && !inner.includes('$')) {
      return inner.trim();
    }
  }
  if (trimmed.length >= 5 && trimmed.startsWith('\\(') && trimmed.endsWith('\\)')) {
    const inner = trimmed.slice(2, -2);
    if (inner.length > 0) {
      return inner.trim();
    }
  }
  return raw;
}

/**
 * Normalizes a raw math token for dictionary/inspector lookup:
 * trims whitespace, removes outer `$...$`/`\(...\)` delimiters, collapses spaces,
 * and unwraps simple braced scripts (`d_{model}` -> `d_model`, `W_{i}^{Q}` -> `W_i^Q`).
 */
export function normalizeMathSymbol(input: string): string {
  const unwrapped = stripOuterMathDelimiters(input ?? '').trim();
  if (!unwrapped) return '';
  return unwrapped
    .replace(/\s+/g, ' ')
    .replace(/([_^])\{([A-Za-z0-9α-ωΑ-Ω⊙]+)\}/g, '$1$2');
}

function isAsciiLetter(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isAsciiUpper(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 65 && c <= 90;
}

function isAsciiLower(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 97 && c <= 122;
}

function isAsciiDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function isAsciiAlnum(ch: string): boolean {
  return isAsciiLetter(ch) || isAsciiDigit(ch);
}

function tokenizeMath(rawInput: string): RawToken[] {
  const input = stripOuterMathDelimiters(rawInput);
  const tokens: RawToken[] = [];
  const len = input.length;
  let i = 0;

  while (i < len) {
    const ch = input[i];

    // Whitespace
    if (/\s/.test(ch)) {
      let end = i + 1;
      while (end < len && /\s/.test(input[end])) end += 1;
      tokens.push({ kind: 'space', value: input.slice(i, end) });
      i = end;
      continue;
    }

    // Structural script / group / radical characters
    if (ch === '_') {
      tokens.push({ kind: 'sub_op', value: '_' });
      i += 1;
      continue;
    }
    if (ch === '^') {
      tokens.push({ kind: 'sup_op', value: '^' });
      i += 1;
      continue;
    }
    if (ch === '√') {
      tokens.push({ kind: 'rad_op', value: '√' });
      i += 1;
      continue;
    }
    if (ch === '{') {
      tokens.push({ kind: 'lbrace', value: '{' });
      i += 1;
      continue;
    }
    if (ch === '}') {
      tokens.push({ kind: 'rbrace', value: '}' });
      i += 1;
      continue;
    }

    // LaTeX commands (\sqrt, \frac, \alpha, \mathbb, \mathrm, \text, ...)
    if (ch === '\\' && i + 1 < len && isAsciiLetter(input[i + 1])) {
      let end = i + 2;
      while (end < len && isAsciiLetter(input[end])) end += 1;
      const cmd = input.slice(i + 1, end);

      if (cmd === 'sqrt') {
        tokens.push({ kind: 'latex_sqrt', value: '\\sqrt' });
      } else if (cmd === 'frac' || cmd === 'tfrac' || cmd === 'dfrac') {
        tokens.push({ kind: 'latex_frac', value: `\\${cmd}` });
      } else if (cmd === 'mathbb') {
        tokens.push({ kind: 'latex_mathbb', value: '\\mathbb' });
      } else if (cmd === 'mathrm' || cmd === 'text' || cmd === 'operatorname' || cmd === 'mathbf') {
        tokens.push({ kind: 'latex_upright', value: `\\${cmd}` });
      } else if (LATEX_SYMBOL_MAP[cmd]) {
        const mapped = LATEX_SYMBOL_MAP[cmd];
        tokens.push({ kind: mapped.kind, value: mapped.value });
      } else if (UPRIGHT_FUNCTIONS.has(cmd)) {
        tokens.push({ kind: 'func', value: cmd });
      } else {
        tokens.push({ kind: 'ident', value: `\\${cmd}` });
      }
      i = end;
      continue;
    }

    // Numeric literals (including decimals like 0.9, 5.1 and scientific notation like 1e-4)
    if (isAsciiDigit(ch)) {
      let end = i + 1;
      while (end < len && isAsciiDigit(input[end])) end += 1;
      if (end + 1 < len && input[end] === '.' && isAsciiDigit(input[end + 1])) {
        end += 2;
        while (end < len && isAsciiDigit(input[end])) end += 1;
      }
      // Scientific notation: e.g. 1e-4, 3.5E+6
      if (end < len && (input[end] === 'e' || input[end] === 'E')) {
        let expPos = end + 1;
        if (expPos < len && (input[expPos] === '+' || input[expPos] === '-')) expPos += 1;
        if (expPos < len && isAsciiDigit(input[expPos])) {
          expPos += 1;
          while (expPos < len && isAsciiDigit(input[expPos])) expPos += 1;
          end = expPos;
        }
      }
      tokens.push({ kind: 'number', value: input.slice(i, end) });
      i = end;

      // Handle coefficient + single lowercase variable (e.g. `2i` -> `2` + `i`)
      // while leaving multi-letter units (`350Hz`, `10ms`) or dimension tags (`2D`, `3D`) upright.
      if (i < len && isAsciiLower(input[i])) {
        const nextAfter = i + 1 < len ? input[i + 1] : '';
        if (!nextAfter || !isAsciiAlnum(nextAfter)) {
          tokens.push({ kind: 'var', value: input[i] });
          i += 1;
        }
      } else if (i < len && isAsciiUpper(input[i])) {
        const nextAfter = i + 1 < len ? input[i + 1] : '';
        if (!nextAfter || !isAsciiAlnum(nextAfter)) {
          // Single uppercase after digit like `2D`, `3D`, `2N` -> keep upright ident for `D`, italic var otherwise
          if (input[i] === 'D') {
            tokens.push({ kind: 'ident', value: 'D' });
            i += 1;
          }
        }
      }
      continue;
    }

    // ASCII letters / alphanumeric identifiers (GW150914, L1, H1, BLEU, softmax, PE, QK^T, d, k)
    if (isAsciiLetter(ch)) {
      let end = i + 1;
      let hasDigit = false;
      while (end < len && isAsciiAlnum(input[end])) {
        if (isAsciiDigit(input[end])) hasDigit = true;
        end += 1;
      }
      const word = input.slice(i, end);

      if (hasDigit) {
        // Plain alphanumeric identifiers/event IDs like GW150914, L1, H1, conv3, ResNet50
        tokens.push({ kind: 'ident', value: word });
      } else if (word.length === 1) {
        tokens.push({ kind: 'var', value: word });
      } else if (UPRIGHT_FUNCTIONS.has(word)) {
        tokens.push({ kind: 'func', value: word });
      } else if (
        word.length === 2 &&
        isAsciiUpper(word[0]) &&
        isAsciiUpper(word[1]) &&
        !UPRIGHT_TWO_LETTER_ACRONYMS.has(word) &&
        (input[end] === '^' || word === 'QK')
      ) {
        // Matrix product like `QK^T` -> italic `Q`, italic `K` (so `^T` attaches cleanly to `K`)
        tokens.push({ kind: 'var', value: word[0] });
        tokens.push({ kind: 'var', value: word[1] });
      } else if (
        word.length === 2 &&
        isAsciiLower(word[0]) &&
        isAsciiUpper(word[1]) &&
        (input[end] === '_' || input[end] === '^')
      ) {
        // Vector-matrix product with script like `xW_1` -> italic `x`, italic `W`
        tokens.push({ kind: 'var', value: word[0] });
        tokens.push({ kind: 'var', value: word[1] });
      } else {
        // Multi-letter words/acronyms/units (`model`, `pos`, `BLEU`, `Hz`, `drop`, `ff`) -> upright
        tokens.push({ kind: 'ident', value: word });
      }
      i = end;
      continue;
    }

    // Lowercase Greek letters -> italic variable
    if (LOWERCASE_GREEK_RE.test(ch)) {
      tokens.push({ kind: 'var', value: ch });
      i += 1;
      continue;
    }

    // Delimiters & punctuation
    if (DELIM_CHAR_RE.test(ch)) {
      tokens.push({ kind: 'delim', value: ch });
      i += 1;
      continue;
    }

    // Everything else (math operators, uppercase Greek, blackboard bold ℝ/ℕ/ℤ, ∑, ∏, ⊙, Unicode scripts)
    tokens.push({ kind: 'operator', value: ch });
    i += 1;
  }

  return tokens;
}

/**
 * Computes O(n) matched bracket indices for `(...)` and `[...]` so unclosed or
 * half-open intervals like `[0, 1)` degrade gracefully without backtracking.
 */
function computeMatchedBrackets(tokens: RawToken[]): Map<number, number> {
  const matches = new Map<number, number>();
  const stack: Array<{ index: number; open: string }> = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind === 'delim' && (tok.value === '(' || tok.value === '[')) {
      stack.push({ index: i, open: tok.value });
    } else if (tok.kind === 'delim' && (tok.value === ')' || tok.value === ']')) {
      const expected = tok.value === ')' ? '(' : '[';
      for (let s = stack.length - 1; s >= 0; s -= 1) {
        if (stack[s].open === expected) {
          matches.set(stack[s].index, i);
          stack.length = s;
          break;
        }
      }
    }
  }

  return matches;
}

class InlineMathParser {
  private readonly tokens: RawToken[];
  private readonly bracketMatches: Map<number, number>;
  private pos = 0;

  constructor(tokens: RawToken[]) {
    this.tokens = tokens;
    this.bracketMatches = computeMatchedBrackets(tokens);
  }

  parseAll(): InlineMathNode[] {
    return this.parseSequence(null, 0);
  }

  private peek(offset = 0): RawToken | undefined {
    return this.tokens[this.pos + offset];
  }

  private advance(): RawToken | undefined {
    const tok = this.tokens[this.pos];
    if (tok !== undefined) this.pos += 1;
    return tok;
  }

  private parseSequence(stopAt: 'rbrace' | number | null, depth: number): InlineMathNode[] {
    const nodes: InlineMathNode[] = [];

    while (this.pos < this.tokens.length) {
      if (typeof stopAt === 'number' && this.pos >= stopAt) break;
      const tok = this.peek();
      if (!tok) break;
      if (stopAt === 'rbrace' && tok.kind === 'rbrace') break;

      const startPos = this.pos;
      const node = this.parseItem(depth);
      if (node) {
        nodes.push(node);
      } else if (this.pos === startPos) {
        // Strict forward-progress invariant: never infinite-loop on any malformed token
        const skipped = this.advance();
        if (skipped) {
          nodes.push(this.tokenToFallbackNode(skipped));
        }
      }
    }

    return nodes;
  }

  private tokenToFallbackNode(tok: RawToken): InlineMathNode {
    switch (tok.kind) {
      case 'var':
        return { type: 'var', value: tok.value };
      case 'func':
        return { type: 'func', value: tok.value };
      case 'ident':
        return { type: 'ident', value: tok.value };
      case 'number':
        return { type: 'number', value: tok.value };
      case 'space':
        return { type: 'space', value: tok.value };
      case 'delim':
      case 'lbrace':
      case 'rbrace':
        return { type: 'delim', value: tok.value };
      default:
        return { type: 'operator', value: tok.value };
    }
  }

  private parseItem(depth: number): InlineMathNode | null {
    const tok = this.peek();
    if (!tok) return null;

    if (tok.kind === 'space') {
      this.advance();
      return { type: 'space', value: tok.value };
    }

    // Radical expressions: `√d_k`, `√(d_k)`, `√{d_k}`, `\sqrt{d_k}`, `\sqrt[n]{x}`
    if (tok.kind === 'rad_op' || tok.kind === 'latex_sqrt') {
      const radNode = this.parseRadical(depth);
      return this.attachTrailingScripts(radNode, depth);
    }

    // LaTeX `\frac{a}{b}` -> clean inline `a / b` (keeps inline line-height flat)
    if (tok.kind === 'latex_frac') {
      return this.parseLatexFrac(depth);
    }

    // LaTeX `\mathbb{R}` -> `ℝ` (and can carry trailing scripts like `\mathbb{R}^{d_k}`)
    if (tok.kind === 'latex_mathbb') {
      const bbNode = this.parseLatexMathbb(depth);
      return this.attachTrailingScripts(bbNode, depth);
    }

    // LaTeX `\mathrm{...}` / `\text{...}` -> upright identifier
    if (tok.kind === 'latex_upright') {
      const upNode = this.parseLatexUpright(depth);
      return this.attachTrailingScripts(upNode, depth);
    }

    // Dangling `_` or `^` with no base
    if (tok.kind === 'sub_op' || tok.kind === 'sup_op') {
      this.advance();
      return { type: 'operator', value: tok.value };
    }

    const base = this.parsePrimary(depth);
    if (!base) return null;
    return this.attachTrailingScripts(base, depth);
  }

  private parsePrimary(depth: number): InlineMathNode | null {
    const tok = this.peek();
    if (!tok) return null;

    // Matched parenthesized or bracketed group `(...)` / `[...]`
    if (tok.kind === 'delim' && (tok.value === '(' || tok.value === '[')) {
      const closeIndex = this.bracketMatches.get(this.pos);
      if (closeIndex !== undefined && depth < MAX_PARSE_DEPTH) {
        const open = tok.value;
        const close = this.tokens[closeIndex].value;
        this.advance(); // consume open
        const children = this.parseSequence(closeIndex, depth + 1);
        if (this.pos === closeIndex) {
          this.advance(); // consume close
        }
        return { type: 'group', open, close, children };
      }
      this.advance();
      return { type: 'delim', value: tok.value };
    }

    // Standalone `{` not consumed as a script/radical argument -> literal delimiter
    if (tok.kind === 'lbrace' || tok.kind === 'rbrace') {
      this.advance();
      return { type: 'delim', value: tok.value };
    }

    this.advance();
    return this.tokenToFallbackNode(tok);
  }

  private attachTrailingScripts(base: InlineMathNode, depth: number): InlineMathNode {
    if (depth >= MAX_PARSE_DEPTH) return base;

    let current: InlineMathNode = base;
    let sub: InlineMathNode[] | undefined;
    let sup: InlineMathNode[] | undefined;

    while (this.pos < this.tokens.length) {
      const tok = this.peek();
      if (!tok || (tok.kind !== 'sub_op' && tok.kind !== 'sup_op')) break;

      const isSub = tok.kind === 'sub_op';
      const opPos = this.pos;
      this.advance(); // consume `_` or `^`

      const arg = this.parseScriptArgument(isSub, depth + 1);
      if (!arg) {
        // Dangling `_` or `^` with no valid argument: leave operator untouched for main loop
        this.pos = opPos;
        break;
      }

      if (arg.length === 0) {
        // Empty braces like `d_{}`: silently ignore empty script
        continue;
      }

      if (isSub) {
        if (sub !== undefined) {
          // Repeated subscript like `x_a_b`: nest cleanly without dropping data
          current = { type: 'script', base: current, sub, sup };
          sub = arg;
          sup = undefined;
        } else {
          sub = arg;
        }
      } else {
        if (sup !== undefined) {
          current = { type: 'script', base: current, sub, sup };
          sub = undefined;
          sup = arg;
        } else {
          sup = arg;
        }
      }
    }

    if (sub !== undefined || sup !== undefined) {
      return { type: 'script', base: current, sub, sup };
    }
    return current;
  }

  private parseBracedGroup(depth: number): InlineMathNode[] {
    // Caller verified peek() is `lbrace`
    this.advance(); // consume `{`
    if (depth >= MAX_PARSE_DEPTH) {
      // Depth safety fallback: read flat until matching `}` or EOF
      const flat: InlineMathNode[] = [];
      while (this.pos < this.tokens.length) {
        const tok = this.peek();
        if (!tok) break;
        if (tok.kind === 'rbrace') {
          this.advance();
          break;
        }
        this.advance();
        flat.push(this.tokenToFallbackNode(tok));
      }
      return flat;
    }

    const inner = this.parseSequence('rbrace', depth + 1);
    if (this.peek()?.kind === 'rbrace') {
      this.advance(); // consume matching `}`
    }
    // If `}` is missing (malformed unclosed brace), inner already holds everything gracefully!
    return inner;
  }

  private parseScriptArgument(isSub: boolean, depth: number): InlineMathNode[] | null {
    const tok = this.peek();
    if (!tok) return null;

    // Braced group: `d_{model}`, `10^{-21}`, `∑_{i=1}^{d_k}`, `PE_{(pos, 2i)}`
    if (tok.kind === 'lbrace') {
      return this.parseBracedGroup(depth);
    }

    // Never attach whitespace or closing delimiters as a script operand
    if (tok.kind === 'space' || tok.kind === 'rbrace') return null;
    if (tok.kind === 'delim' && (tok.value === ')' || tok.value === ']' || tok.value === ',' || tok.value === ';')) {
      return null;
    }

    // Unbraced parenthesized group as script: e.g. `PE_(pos, 2i)` or `e^(-x)`
    if (tok.kind === 'delim' && tok.value === '(') {
      const group = this.parsePrimary(depth);
      return group ? [group] : null;
    }

    // Unbraced radical as script: e.g. `x_√2`
    if (tok.kind === 'rad_op' || tok.kind === 'latex_sqrt') {
      return [this.parseRadical(depth)];
    }

    // Unbraced signed superscript: e.g. `10^-21`, `x^-1`, `x^+`, `x^-`
    if (
      !isSub &&
      tok.kind === 'operator' &&
      (tok.value === '-' || tok.value === '+' || tok.value === '−')
    ) {
      this.advance();
      const signNode: InlineMathNode = { type: 'operator', value: tok.value };
      const next = this.peek();
      if (next && (next.kind === 'number' || next.kind === 'var' || next.kind === 'ident')) {
        this.advance();
        return [signNode, this.tokenToFallbackNode(next)];
      }
      return [signNode];
    }

    // Unbraced single atom: `d_k`, `d_model`, `W_i^Q`, `n^2`, `M_⊙`, `x^*`, `W^⊤`, `x_α`
    if (
      tok.kind === 'var' ||
      tok.kind === 'func' ||
      tok.kind === 'ident' ||
      tok.kind === 'number' ||
      tok.kind === 'operator'
    ) {
      this.advance();
      return [this.tokenToFallbackNode(tok)];
    }

    return null;
  }

  private parseRadical(depth: number): InlineMathNode {
    const startTok = this.advance()!; // consume `√` or `\sqrt`
    if (depth >= MAX_PARSE_DEPTH) {
      return { type: 'operator', value: '√' };
    }

    // Optional whitespace after `√` (e.g. `√ d_k` or `√ (d_k)`)
    const savedBeforeSpace = this.pos;
    if (this.peek()?.kind === 'space') {
      this.advance();
    }

    // Optional `\sqrt[n]{x}` root index
    let indexNodes: InlineMathNode[] | undefined;
    if (startTok.kind === 'latex_sqrt' && this.peek()?.kind === 'delim' && this.peek()?.value === '[') {
      const idxGroup = this.parsePrimary(depth + 1);
      if (idxGroup && idxGroup.type === 'group') {
        indexNodes = idxGroup.children;
      }
      if (this.peek()?.kind === 'space') this.advance();
    }

    const next = this.peek();
    if (!next || next.kind === 'rbrace') {
      this.pos = savedBeforeSpace;
      return { type: 'operator', value: '√' };
    }

    // Braced radicand: `√{d_k}` or `\sqrt{d_k}`
    if (next.kind === 'lbrace') {
      const radicand = this.parseBracedGroup(depth + 1);
      if (radicand.length === 0) {
        this.pos = savedBeforeSpace;
        return { type: 'operator', value: '√' };
      }
      return { type: 'radical', radicand, index: indexNodes };
    }

    // Parenthesized radicand: `√(d_k)` or `√(a + b)` — unwrap outer grouping parens under vinculum
    if (next.kind === 'delim' && next.value === '(') {
      const closeIdx = this.bracketMatches.get(this.pos);
      if (closeIdx !== undefined) {
        this.advance(); // consume `(`
        const radicand = this.parseSequence(closeIdx, depth + 1);
        if (this.pos === closeIdx) this.advance(); // consume `)`
        if (radicand.length === 0) {
          this.pos = savedBeforeSpace;
          return { type: 'operator', value: '√' };
        }
        return { type: 'radical', radicand, index: indexNodes };
      }
      // Malformed unclosed `√(d_k`: consume remaining tokens gracefully inside radicand
      this.advance(); // consume `(`
      const radicand = this.parseSequence('rbrace', depth + 1);
      if (radicand.length === 0) {
        this.pos = savedBeforeSpace;
        return { type: 'operator', value: '√' };
      }
      return { type: 'radical', radicand, index: indexNodes };
    }

    // Reject stray closing punctuation/delimiters as radicand
    if (next.kind === 'delim' && (next.value === ')' || next.value === ']' || next.value === ',' || next.value === ';')) {
      this.pos = savedBeforeSpace;
      return { type: 'operator', value: '√' };
    }

    // Single primary + its scripts as radicand: `√d_k`, `√d_{model}`, `√2`, `√x_i^2`
    if (next.kind === 'rad_op' || next.kind === 'latex_sqrt') {
      const innerRad = this.parseRadical(depth + 1);
      return { type: 'radical', radicand: [innerRad], index: indexNodes };
    }

    const atom = this.parsePrimary(depth + 1);
    if (!atom) {
      this.pos = savedBeforeSpace;
      return { type: 'operator', value: '√' };
    }
    const withScripts = this.attachTrailingScripts(atom, depth + 1);
    return { type: 'radical', radicand: [withScripts], index: indexNodes };
  }

  private parseLatexFrac(depth: number): InlineMathNode {
    this.advance(); // consume `\frac`
    if (this.peek()?.kind === 'space') this.advance();
    const num = this.peek()?.kind === 'lbrace' ? this.parseBracedGroup(depth + 1) : [];
    if (this.peek()?.kind === 'space') this.advance();
    const den = this.peek()?.kind === 'lbrace' ? this.parseBracedGroup(depth + 1) : [];
    if (num.length === 0 && den.length === 0) {
      return { type: 'operator', value: '/' };
    }
    return {
      type: 'group',
      open: '',
      close: '',
      children: [...num, { type: 'operator', value: '/' }, ...den],
    };
  }

  private parseLatexMathbb(depth: number): InlineMathNode {
    this.advance(); // consume `\mathbb`
    if (this.peek()?.kind === 'space') this.advance();
    if (this.peek()?.kind === 'lbrace') {
      const inner = this.parseBracedGroup(depth + 1);
      if (inner.length === 1 && (inner[0].type === 'var' || inner[0].type === 'ident')) {
        const mapped = BLACKBOARD_MAP[inner[0].value];
        if (mapped) return { type: 'operator', value: mapped };
      }
      return { type: 'group', open: '', close: '', children: inner };
    }
    const next = this.peek();
    if (next && (next.kind === 'var' || next.kind === 'ident') && BLACKBOARD_MAP[next.value]) {
      this.advance();
      return { type: 'operator', value: BLACKBOARD_MAP[next.value] };
    }
    return { type: 'ident', value: '\\mathbb' };
  }

  private parseLatexUpright(depth: number): InlineMathNode {
    const cmd = this.advance()!;
    if (this.peek()?.kind === 'space') this.advance();
    if (this.peek()?.kind === 'lbrace') {
      const inner = this.parseBracedGroup(depth + 1);
      const flatText = extractPlainTextFromNodes(inner);
      if (flatText) {
        return { type: 'ident', value: flatText };
      }
    }
    return { type: 'ident', value: cmd.value };
  }
}

function extractPlainTextFromNodes(nodes: InlineMathNode[]): string {
  let out = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'var':
      case 'func':
      case 'ident':
      case 'number':
      case 'operator':
      case 'delim':
      case 'space':
        out += node.value;
        break;
      case 'group':
        out += node.open + extractPlainTextFromNodes(node.children) + node.close;
        break;
      case 'script':
        out +=
          extractPlainTextFromNodes([node.base]) +
          (node.sub ? extractPlainTextFromNodes(node.sub) : '') +
          (node.sup ? extractPlainTextFromNodes(node.sup) : '');
        break;
      case 'radical':
        out +=
          (node.index ? extractPlainTextFromNodes(node.index) : '') +
          '√' +
          extractPlainTextFromNodes(node.radicand);
        break;
    }
  }
  return out;
}

/**
 * Pure, zero-dependency recursive-descent parser turning inline math expressions
 * (e.g. `d_k`, `d_{model}`, `W_i^Q ∈ ℝ^{d_{model}×d_k}`, `1/√d_k`, `∑_{i=1}^{d_k} q_i k_i`,
 * `PE_{(pos, 2i)}`, `10^{-21}`, `M_⊙`, `softmax(QK^T / √d_k)V`, `O(n^2 · d)`)
 * into a structured AST. Never throws on malformed or unclosed braces.
 */
export function parseInlineMathAst(input: string): InlineMathNode[] {
  if (!input) return [];
  const tokens = tokenizeMath(input);
  if (tokens.length === 0) return [];
  return new InlineMathParser(tokens).parseAll();
}

function getOperatorMargin(
  value: string,
  prevNode: InlineMathNode | undefined,
  nextNode: InlineMathNode | undefined,
  scriptDepth: number,
): string | undefined {
  const hasPrevSpace = prevNode?.type === 'space';
  const hasNextSpace = nextNode?.type === 'space';
  if (hasPrevSpace || hasNextSpace) return undefined;

  // Unary sign (e.g. `-21` inside `10^{-21}` or `(-x)`) gets zero extra margin
  const isUnaryPosition =
    prevNode === undefined ||
    prevNode.type === 'operator' ||
    (prevNode.type === 'delim' && (prevNode.value === '(' || prevNode.value === '[' || prevNode.value === ','));

  if ((value === '-' || value === '+' || value === '−') && isUnaryPosition) {
    return undefined;
  }

  if (scriptDepth > 0) {
    if (SPACE_REL_OPERATOR_RE.test(value) || BINARY_OP_RE.test(value)) {
      return '0.03em';
    }
    return undefined;
  }

  if (SPACE_REL_OPERATOR_RE.test(value)) {
    return '0.14em';
  }
  if (BINARY_OP_RE.test(value) && nextNode !== undefined) {
    return '0.08em';
  }
  return undefined;
}

function renderNodeList(nodes: InlineMathNode[], scriptDepth: number, keyPrefix: string): ReactNode {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    const prev = index > 0 ? nodes[index - 1] : undefined;
    const next = index + 1 < nodes.length ? nodes[index + 1] : undefined;
    return renderNode(node, scriptDepth, key, prev, next);
  });
}

function renderNode(
  node: InlineMathNode,
  scriptDepth: number,
  key: string,
  prev?: InlineMathNode,
  next?: InlineMathNode,
): ReactNode {
  switch (node.type) {
    case 'var':
      return (
        <span
          key={key}
          className="italic"
          data-math-node="var"
          style={{ fontStyle: 'italic' }}
        >
          {node.value}
        </span>
      );

    case 'func':
      return (
        <span
          key={key}
          className="not-italic"
          data-math-node="func"
          style={{ fontStyle: 'normal' }}
        >
          {node.value}
        </span>
      );

    case 'ident':
      return (
        <span
          key={key}
          className="not-italic"
          data-math-node="ident"
          style={{ fontStyle: 'normal' }}
        >
          {node.value}
        </span>
      );

    case 'number':
      return (
        <span
          key={key}
          className="not-italic"
          data-math-node="number"
          style={{ fontStyle: 'normal' }}
        >
          {node.value}
        </span>
      );

    case 'operator': {
      const marginInline = getOperatorMargin(node.value, prev, next, scriptDepth);
      return (
        <span
          key={key}
          className="not-italic"
          data-math-node="operator"
          style={{
            fontStyle: 'normal',
            ...(marginInline ? { marginInline } : undefined),
          }}
        >
          {node.value}
        </span>
      );
    }

    case 'delim':
      return (
        <span
          key={key}
          className="not-italic"
          data-math-node="delim"
          style={{ fontStyle: 'normal' }}
        >
          {node.value}
        </span>
      );

    case 'space':
      return <Fragment key={key}>{node.value}</Fragment>;

    case 'group':
      return (
        <span
          key={key}
          className="not-italic"
          data-math-node="group"
          style={{ fontStyle: 'normal' }}
        >
          {node.open ? (
            <span className="not-italic" style={{ fontStyle: 'normal' }}>
              {node.open}
            </span>
          ) : null}
          {renderNodeList(node.children, scriptDepth, `${key}-g`)}
          {node.close ? (
            <span className="not-italic" style={{ fontStyle: 'normal' }}>
              {node.close}
            </span>
          ) : null}
        </span>
      );

    case 'script': {
      const hasSub = Boolean(node.sub && node.sub.length > 0);
      const hasSup = Boolean(node.sup && node.sup.length > 0);
      const nextDepth = scriptDepth + 1;
      const singleScriptSize = scriptDepth === 0 ? '0.72em' : '0.8em';
      const isItalicBase = node.base.type === 'var';

      return (
        <span
          key={key}
          className="whitespace-nowrap"
          data-math-node="script"
          style={{ fontStyle: 'normal', whiteSpace: 'nowrap' }}
        >
          {renderNode(node.base, scriptDepth, `${key}-b`)}
          {hasSub && hasSup ? (
            <span
              className="inline-flex flex-col-reverse items-start justify-center leading-none"
              data-math-part="stacked-scripts"
              style={{
                display: 'inline-flex',
                flexDirection: 'column-reverse',
                alignItems: 'flex-start',
                justifyContent: 'center',
                verticalAlign: 'middle',
                position: 'relative',
                top: '-0.04em',
                fontSize: scriptDepth === 0 ? '0.62em' : '0.72em',
                lineHeight: 0.88,
                marginLeft: isItalicBase ? '0.12em' : '0.04em',
                rowGap: 0,
              }}
            >
              <sub
                className="static align-baseline leading-none"
                style={{
                  position: 'static',
                  verticalAlign: 'baseline',
                  fontSize: '1em',
                  lineHeight: 0.88,
                }}
              >
                {renderNodeList(node.sub!, nextDepth, `${key}-sub`)}
              </sub>
              <sup
                className="static align-baseline leading-none"
                style={{
                  position: 'static',
                  verticalAlign: 'baseline',
                  fontSize: '1em',
                  lineHeight: 0.88,
                }}
              >
                {renderNodeList(node.sup!, nextDepth, `${key}-sup`)}
              </sup>
            </span>
          ) : hasSub ? (
            <sub
              className="inline leading-none"
              style={{
                fontSize: singleScriptSize,
                lineHeight: 0,
                position: 'relative',
                verticalAlign: 'baseline',
                bottom: '-0.22em',
                marginLeft: '0.02em',
              }}
            >
              {renderNodeList(node.sub!, nextDepth, `${key}-sub`)}
            </sub>
          ) : hasSup ? (
            <sup
              className="inline leading-none"
              style={{
                fontSize: singleScriptSize,
                lineHeight: 0,
                position: 'relative',
                verticalAlign: 'baseline',
                top: '-0.42em',
                marginLeft: '0.02em',
              }}
            >
              {renderNodeList(node.sup!, nextDepth, `${key}-sup`)}
            </sup>
          ) : null}
        </span>
      );
    }

    case 'radical':
      return (
        <span
          key={key}
          className="inline-flex items-baseline whitespace-nowrap not-italic"
          data-math-node="radical"
          style={{
            display: 'inline-flex',
            alignItems: 'baseline',
            whiteSpace: 'nowrap',
            fontStyle: 'normal',
          }}
        >
          {node.index && node.index.length > 0 ? (
            <sup
              className="inline leading-none"
              style={{
                fontSize: '0.64em',
                lineHeight: 0,
                position: 'relative',
                verticalAlign: 'baseline',
                top: '-0.46em',
                marginRight: '-0.12em',
              }}
            >
              {renderNodeList(node.index, scriptDepth + 1, `${key}-ridx`)}
            </sup>
          ) : null}
          <span
            className="not-italic"
            data-math-part="radical-sign"
            style={{
              fontStyle: 'normal',
              lineHeight: 1,
              marginRight: '-0.05em',
            }}
          >
            √
          </span>
          <span
            className="border-t border-current"
            data-math-part="radicand"
            style={{
              borderTopWidth: '1px',
              borderTopStyle: 'solid',
              borderTopColor: 'currentColor',
              paddingTop: '0.06em',
              paddingInline: '0.06em',
              lineHeight: 1.04,
            }}
          >
            {renderNodeList(node.radicand, scriptDepth, `${key}-rad`)}
          </span>
        </span>
      );
  }
}

export const InlineMath = memo(function InlineMath({
  text,
  className,
  interactive = false,
  onSymbolClick,
  ariaLabel,
}: InlineMathProps) {
  const { t } = useI18n();
  const ast = useMemo(() => parseInlineMathAst(text), [text]);
  const normalizedSymbol = useMemo(() => normalizeMathSymbol(text), [text]);
  const rendered = useMemo(() => renderNodeList(ast, 0, 'm'), [ast]);

  const isClickable = Boolean(interactive && onSymbolClick);

  if (isClickable && onSymbolClick) {
    const resolvedAriaLabel =
      ariaLabel ?? t('peek.showDefinition', { name: normalizedSymbol || text });

    return (
      <button
        type="button"
        data-inline-math="true"
        data-math-symbol={normalizedSymbol}
        aria-label={resolvedAriaLabel}
        onClick={(e) => {
          e.stopPropagation();
          onSymbolClick(normalizedSymbol, e.currentTarget);
        }}
        className={clsx(
          'overlay-math-span overlay-math-interactive',
          'inline appearance-none border-0 border-b border-dotted border-transparent hover:border-current focus-visible:border-current bg-transparent p-0 m-0 text-inherit align-baseline cursor-pointer rounded-[2px] transition-colors',
          className,
        )}
        style={{ fontStyle: 'normal', paddingBlock: 0 }}
      >
        {rendered}
      </button>
    );
  }

  return (
    <span
      data-inline-math="true"
      data-math-symbol={normalizedSymbol || undefined}
      aria-label={ariaLabel}
      className={clsx('overlay-math-span', className)}
      style={{ fontStyle: 'normal' }}
    >
      {rendered}
    </span>
  );
});
