// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import inlineMathSource from '../InlineMath.tsx?raw';
import {
  InlineMath,
  normalizeMathSymbol,
  parseInlineMathAst,
  type InlineMathNode,
} from '../InlineMath';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MountedView {
  container: HTMLDivElement;
  unmount: () => void;
}

const activeViews: MountedView[] = [];

function renderIntoDom(element: ReactElement): MountedView {
  const container = document.createElement('div');
  document.body.appendChild(container);
  let root: Root | null = null;
  act(() => {
    root = createRoot(container);
    root.render(element);
  });
  const view: MountedView = {
    container,
    unmount: () => {
      act(() => {
        root?.unmount();
      });
      container.remove();
    },
  };
  activeViews.push(view);
  return view;
}

afterEach(() => {
  while (activeViews.length > 0) {
    activeViews.pop()?.unmount();
  }
});

describe('parseInlineMathAst pure parser', () => {
  it('parses simple and braced subscripts (d_k, d_v, d_{model}, M_⊙)', () => {
    expect(parseInlineMathAst('d_k')).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'var', value: 'd' },
        sub: [{ type: 'var', value: 'k' }],
      },
    ]);

    expect(parseInlineMathAst('d_v')).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'var', value: 'd' },
        sub: [{ type: 'var', value: 'v' }],
      },
    ]);

    expect(parseInlineMathAst('d_{model}')).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'var', value: 'd' },
        sub: [{ type: 'ident', value: 'model' }],
      },
    ]);

    expect(parseInlineMathAst('M_⊙')).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'var', value: 'M' },
        sub: [{ type: 'operator', value: '⊙' }],
      },
    ]);
  });

  it('parses superscripts and simultaneous sub+sup pairs (10^{-21}, W_i^Q, W^O, ∑_{i=1}^{d_k})', () => {
    expect(parseInlineMathAst('10^{-21}')).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'number', value: '10' },
        sup: [
          { type: 'operator', value: '-' },
          { type: 'number', value: '21' },
        ],
      },
    ]);

    const wiq = parseInlineMathAst('W_i^Q');
    expect(wiq).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'var', value: 'W' },
        sub: [{ type: 'var', value: 'i' }],
        sup: [{ type: 'var', value: 'Q' }],
      },
    ]);

    // Reverse order W^Q_i normalizes into the same simultaneous script node
    expect(parseInlineMathAst('W^Q_i')).toEqual(wiq);

    expect(parseInlineMathAst('W^O')).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'var', value: 'W' },
        sup: [{ type: 'var', value: 'O' }],
      },
    ]);

    expect(parseInlineMathAst('∑_{i=1}^{d_k} q_i k_i')).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'operator', value: '∑' },
        sub: [
          { type: 'var', value: 'i' },
          { type: 'operator', value: '=' },
          { type: 'number', value: '1' },
        ],
        sup: [
          {
            type: 'script',
            base: { type: 'var', value: 'd' },
            sub: [{ type: 'var', value: 'k' }],
          },
        ],
      },
      { type: 'space', value: ' ' },
      {
        type: 'script',
        base: { type: 'var', value: 'q' },
        sub: [{ type: 'var', value: 'i' }],
      },
      { type: 'space', value: ' ' },
      {
        type: 'script',
        base: { type: 'var', value: 'k' },
        sub: [{ type: 'var', value: 'i' }],
      },
    ]);
  });

  it('parses nested braces and complex matrix space W_i^Q ∈ ℝ^{d_{model}×d_k}', () => {
    const ast = parseInlineMathAst('W_i^Q ∈ ℝ^{d_{model}×d_k}');
    expect(ast).toHaveLength(5);
    expect(ast[0]).toEqual({
      type: 'script',
      base: { type: 'var', value: 'W' },
      sub: [{ type: 'var', value: 'i' }],
      sup: [{ type: 'var', value: 'Q' }],
    });
    expect(ast[2]).toEqual({ type: 'operator', value: '∈' });
    expect(ast[4]).toEqual({
      type: 'script',
      base: { type: 'operator', value: 'ℝ' },
      sup: [
        {
          type: 'script',
          base: { type: 'var', value: 'd' },
          sub: [{ type: 'ident', value: 'model' }],
        },
        { type: 'operator', value: '×' },
        {
          type: 'script',
          base: { type: 'var', value: 'd' },
          sub: [{ type: 'var', value: 'k' }],
        },
      ],
    });
  });

  it('parses square root expressions (√d_k, √(d_k), 1/√d_k, 1 / √d_k, \\sqrt{d_k})', () => {
    const expectedRad: InlineMathNode = {
      type: 'radical',
      radicand: [
        {
          type: 'script',
          base: { type: 'var', value: 'd' },
          sub: [{ type: 'var', value: 'k' }],
        },
      ],
    };

    expect(parseInlineMathAst('√d_k')).toEqual([expectedRad]);
    expect(parseInlineMathAst('√(d_k)')).toEqual([expectedRad]);
    expect(parseInlineMathAst('\\sqrt{d_k}')).toEqual([expectedRad]);

    expect(parseInlineMathAst('1/√d_k')).toEqual<InlineMathNode[]>([
      { type: 'number', value: '1' },
      { type: 'operator', value: '/' },
      expectedRad,
    ]);

    expect(parseInlineMathAst('1 / √d_k')).toEqual<InlineMathNode[]>([
      { type: 'number', value: '1' },
      { type: 'space', value: ' ' },
      { type: 'operator', value: '/' },
      { type: 'space', value: ' ' },
      expectedRad,
    ]);
  });

  it('parses PE_{(pos, 2i)}, softmax(QK^T / √d_k)V, and O(n^2 · d)', () => {
    expect(parseInlineMathAst('PE_{(pos, 2i)}')).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'func', value: 'PE' },
        sub: [
          {
            type: 'group',
            open: '(',
            close: ')',
            children: [
              { type: 'ident', value: 'pos' },
              { type: 'delim', value: ',' },
              { type: 'space', value: ' ' },
              { type: 'number', value: '2' },
              { type: 'var', value: 'i' },
            ],
          },
        ],
      },
    ]);

    expect(parseInlineMathAst('softmax(QK^T / √d_k)V')).toEqual<InlineMathNode[]>([
      { type: 'func', value: 'softmax' },
      {
        type: 'group',
        open: '(',
        close: ')',
        children: [
          { type: 'var', value: 'Q' },
          {
            type: 'script',
            base: { type: 'var', value: 'K' },
            sup: [{ type: 'var', value: 'T' }],
          },
          { type: 'space', value: ' ' },
          { type: 'operator', value: '/' },
          { type: 'space', value: ' ' },
          {
            type: 'radical',
            radicand: [
              {
                type: 'script',
                base: { type: 'var', value: 'd' },
                sub: [{ type: 'var', value: 'k' }],
              },
            ],
          },
        ],
      },
      { type: 'var', value: 'V' },
    ]);

    expect(parseInlineMathAst('O(n^2 · d)')).toEqual<InlineMathNode[]>([
      { type: 'var', value: 'O' },
      {
        type: 'group',
        open: '(',
        close: ')',
        children: [
          {
            type: 'script',
            base: { type: 'var', value: 'n' },
            sup: [{ type: 'number', value: '2' }],
          },
          { type: 'space', value: ' ' },
          { type: 'operator', value: '·' },
          { type: 'space', value: ' ' },
          { type: 'var', value: 'd' },
        ],
      },
    ]);
  });

  it('never mangles plain identifiers, event IDs, frequencies, or acronyms', () => {
    expect(parseInlineMathAst('GW150914')).toEqual<InlineMathNode[]>([
      { type: 'ident', value: 'GW150914' },
    ]);
    expect(parseInlineMathAst('L1')).toEqual<InlineMathNode[]>([
      { type: 'ident', value: 'L1' },
    ]);
    expect(parseInlineMathAst('H1')).toEqual<InlineMathNode[]>([
      { type: 'ident', value: 'H1' },
    ]);
    expect(parseInlineMathAst('BLEU')).toEqual<InlineMathNode[]>([
      { type: 'ident', value: 'BLEU' },
    ]);
    expect(parseInlineMathAst('35–350 Hz')).toEqual<InlineMathNode[]>([
      { type: 'number', value: '35' },
      { type: 'operator', value: '–' },
      { type: 'number', value: '350' },
      { type: 'space', value: ' ' },
      { type: 'ident', value: 'Hz' },
    ]);
  });

  it('handles deeply nested braces and malformed/unclosed input gracefully without throwing', () => {
    const nested = parseInlineMathAst('a^{b^{c_d}}');
    expect(nested).toHaveLength(1);
    expect(nested[0].type).toBe('script');

    const malformedInputs = [
      '',
      '   ',
      'd_{model',
      'W_i^{Q',
      'x_{a_{b',
      'ℝ^{d_{model}×d_k',
      '{{{',
      '}}}',
      'd_k}',
      'd_{}',
      'x^{}',
      'd_',
      'x^',
      '_k',
      '^2',
      '√',
      '√(',
      '√{',
      '√(d_k',
      'O(n^2',
      '[0, 1)',
      '(0, 1]',
      '\\unknowncmd{x}',
      'a'.repeat(1) + '_{'.repeat(30) + 'x',
      '('.repeat(30) + 'x',
    ];

    for (const bad of malformedInputs) {
      expect(() => parseInlineMathAst(bad)).not.toThrow();
    }

    // Unclosed brace still preserves base and subscript text gracefully
    const unclosed = parseInlineMathAst('d_{model');
    expect(unclosed).toEqual<InlineMathNode[]>([
      {
        type: 'script',
        base: { type: 'var', value: 'd' },
        sub: [{ type: 'ident', value: 'model' }],
      },
    ]);
  });

  it('normalizes math symbols consistently for dictionary/inspector lookup', () => {
    expect(normalizeMathSymbol('d_k')).toBe('d_k');
    expect(normalizeMathSymbol('d_{k}')).toBe('d_k');
    expect(normalizeMathSymbol('d_{model}')).toBe('d_model');
    expect(normalizeMathSymbol('W_{i}^{Q}')).toBe('W_i^Q');
    expect(normalizeMathSymbol('  $d_{model}$  ')).toBe('d_model');
    expect(normalizeMathSymbol('M_{⊙}')).toBe('M_⊙');
    expect(normalizeMathSymbol('10^{-21}')).toBe('10^{-21}');
  });
});

describe('InlineMath React component rendering & interaction', () => {
  it('renders real <sub> and <sup> elements with preserved readable textContent', () => {
    const cases: Array<{
      input: string;
      expectedText: string;
      minSubs: number;
      minSups: number;
    }> = [
      { input: 'd_k', expectedText: 'dk', minSubs: 1, minSups: 0 },
      { input: 'd_v', expectedText: 'dv', minSubs: 1, minSups: 0 },
      { input: 'd_{model}', expectedText: 'dmodel', minSubs: 1, minSups: 0 },
      { input: 'W_i^Q ∈ ℝ^{d_{model}×d_k}', expectedText: 'WiQ ∈ ℝdmodel×dk', minSubs: 3, minSups: 2 },
      { input: '1/√d_k', expectedText: '1/√dk', minSubs: 1, minSups: 0 },
      { input: '∑_{i=1}^{d_k} q_i k_i', expectedText: '∑i=1dk qi ki', minSubs: 4, minSups: 1 },
      { input: 'PE_{(pos, 2i)}', expectedText: 'PE(pos, 2i)', minSubs: 1, minSups: 0 },
      { input: '10^{-21}', expectedText: '10-21', minSubs: 0, minSups: 1 },
      { input: 'M_⊙', expectedText: 'M⊙', minSubs: 1, minSups: 0 },
      { input: 'softmax(QK^T / √d_k)V', expectedText: 'softmax(QKT / √dk)V', minSubs: 1, minSups: 1 },
      { input: 'O(n^2 · d)', expectedText: 'O(n2 · d)', minSubs: 0, minSups: 1 },
      { input: 'W^O ∈ ℝ^{h d_v×d_{model}}', expectedText: 'WO ∈ ℝh dv×dmodel', minSubs: 2, minSups: 2 },
      { input: 'FFN(x) = max(0, xW_1 + b_1)W_2 + b_2', expectedText: 'FFN(x) = max(0, xW1 + b1)W2 + b2', minSubs: 4, minSups: 0 },
      { input: 'PE_{(pos, 2i)} = sin(pos / 10000^{2i / d_{model}})', expectedText: 'PE(pos, 2i) = sin(pos / 100002i / dmodel)', minSubs: 2, minSups: 1 },
      { input: 'Π_int = ∑_i prom_i / C_max', expectedText: 'Πint = ∑i promi / Cmax', minSubs: 4, minSups: 0 },
    ];

    for (const c of cases) {
      const { container, unmount } = renderIntoDom(<InlineMath text={c.input} />);
      expect(container.textContent).toBe(c.expectedText);
      expect(container.querySelectorAll('sub').length).toBeGreaterThanOrEqual(c.minSubs);
      expect(container.querySelectorAll('sup').length).toBeGreaterThanOrEqual(c.minSups);
      unmount();
    }
  });

  it('renders stacked inline-flex script pairs for simultaneous sub+sup (W_i^Q, ∑_{i=1}^{d_k})', () => {
    const { container } = renderIntoDom(<InlineMath text="W_i^Q ∈ ℝ^{d_{model}×d_k}" />);
    const stacked = container.querySelector('[data-math-part="stacked-scripts"]');
    expect(stacked).not.toBeNull();
    expect(stacked?.className).toContain('inline-flex');
    expect(stacked?.querySelector('sub')?.textContent).toBe('i');
    expect(stacked?.querySelector('sup')?.textContent).toBe('Q');

    const { container: sumContainer } = renderIntoDom(<InlineMath text="∑_{i=1}^{d_k} q_i k_i" />);
    const sumStacked = sumContainer.querySelector<HTMLElement>('[data-math-part="stacked-scripts"]');
    expect(sumStacked).not.toBeNull();
    expect(sumStacked?.style.marginLeft).toBe('0.04em');
    expect(sumStacked?.querySelector('sub')?.textContent).toBe('i=1');
    expect(sumStacked?.querySelector('sup')?.textContent).toBe('dk');
    expect(sumStacked?.querySelector('sup sub')?.textContent).toBe('k');

    // Verify stacked sub+sup (W_i^Q / W_i^K / W_i^V) aligns via verticalAlign: middle and gives italic base 0.12em breathing room
    for (const expr of ['W_i^Q', 'W_i^K', 'W_i^V']) {
      const { container: wContainer, unmount } = renderIntoDom(<InlineMath text={expr} />);
      const stackEl = wContainer.querySelector<HTMLElement>('[data-math-part="stacked-scripts"]')!;
      expect(stackEl).not.toBeNull();
      expect(stackEl.style.flexDirection).toBe('column-reverse');
      expect(stackEl.style.verticalAlign).toBe('middle');
      expect(stackEl.style.position).toBe('relative');
      expect(stackEl.style.marginLeft).toBe('0.12em');
      expect(parseFloat(stackEl.style.lineHeight)).toBeLessThanOrEqual(0.92);
      expect(stackEl.querySelector('sub')?.textContent).toBe('i');
      expect(stackEl.querySelector('sup')?.textContent).toBe(expr.slice(-1));
      unmount();
    }
  });

  it('renders radical sign √ with border-t vinculum overbar over radicand', () => {
    for (const expr of ['√d_k', '√(d_k)', '1/√d_k', '1 / √d_k']) {
      const { container, unmount } = renderIntoDom(<InlineMath text={expr} />);
      const radSign = container.querySelector('[data-math-part="radical-sign"]');
      const radicand = container.querySelector<HTMLElement>('[data-math-part="radicand"]');
      expect(radSign?.textContent).toBe('√');
      expect(radicand).not.toBeNull();
      expect(radicand?.className).toContain('border-t');
      expect(radicand?.textContent).toBe('dk');
      expect(radicand?.querySelector('sub')?.textContent).toBe('k');
      unmount();
    }
  });

  it('distinguishes upright math functions/operators from italic Latin variables and lowercase Greek', () => {
    const { container } = renderIntoDom(<InlineMath text="softmax(QK^T / √d_k)V" />);
    const funcEl = container.querySelector<HTMLElement>('[data-math-node="func"]');
    expect(funcEl?.textContent).toBe('softmax');
    expect(funcEl?.style.fontStyle).toBe('normal');

    const vars = Array.from(container.querySelectorAll<HTMLElement>('[data-math-node="var"]'));
    expect(vars.map((el) => el.textContent)).toEqual(['Q', 'K', 'T', 'd', 'k', 'V']);
    for (const v of vars) {
      expect(v.style.fontStyle).toBe('italic');
    }

    const uprightFuncs = [
      'sin',
      'cos',
      'tan',
      'log',
      'ln',
      'exp',
      'min',
      'max',
      'arg',
      'ReLU',
      'GELU',
      'LayerNorm',
      'BatchNorm',
      'Attention',
      'Concat',
      'MultiHead',
      'FFN',
      'PE',
    ];
    for (const fn of uprightFuncs) {
      const { container: fnContainer, unmount } = renderIntoDom(<InlineMath text={`${fn}(x)`} />);
      const el = fnContainer.querySelector<HTMLElement>('[data-math-node="func"]');
      expect(el?.textContent).toBe(fn);
      expect(el?.style.fontStyle).toBe('normal');
      const xVar = fnContainer.querySelector<HTMLElement>('[data-math-node="var"]');
      expect(xVar?.textContent).toBe('x');
      expect(xVar?.style.fontStyle).toBe('italic');
      unmount();
    }

    // Lowercase Greek variables italic, blackboard bold upright
    const { container: greekContainer } = renderIntoDom(<InlineMath text="α ∈ ℝ" />);
    expect(greekContainer.querySelector<HTMLElement>('[data-math-node="var"]')?.textContent).toBe('α');
    expect(greekContainer.querySelector<HTMLElement>('[data-math-node="var"]')?.style.fontStyle).toBe('italic');
    const ops = Array.from(greekContainer.querySelectorAll<HTMLElement>('[data-math-node="operator"]'));
    expect(ops.map((o) => o.textContent)).toEqual(['∈', 'ℝ']);
    for (const op of ops) {
      expect(op.style.fontStyle).toBe('normal');
    }
  });

  it('keeps plain identifiers, event IDs, frequencies, and acronyms upright without sub/sup', () => {
    for (const plain of ['GW150914', 'L1', 'H1', '35–350 Hz', 'BLEU']) {
      const { container, unmount } = renderIntoDom(<InlineMath text={plain} />);
      expect(container.textContent).toBe(plain);
      expect(container.querySelectorAll('sub')).toHaveLength(0);
      expect(container.querySelectorAll('sup')).toHaveLength(0);
      expect(container.querySelectorAll('[data-math-node="var"]')).toHaveLength(0);
      unmount();
    }
  });

  it('renders interactive <button type="button"> with overlay-math-interactive and fires onSymbolClick while stopping propagation', () => {
    const parentClick = vi.fn();
    const onSymbolClick = vi.fn();

    const { container } = renderIntoDom(
      <div onClick={parentClick}>
        <InlineMath
          text="d_{model}"
          interactive
          onSymbolClick={onSymbolClick}
          className="custom-math"
        />
      </div>,
    );

    const btn = container.querySelector<HTMLButtonElement>('button[type="button"]');
    expect(btn).not.toBeNull();
    expect(btn?.className).toContain('overlay-math-span');
    expect(btn?.className).toContain('overlay-math-interactive');
    expect(btn?.className).toContain('custom-math');
    expect(btn?.textContent).toBe('dmodel');
    expect(btn?.getAttribute('aria-label')).toContain('d_model');

    act(() => {
      btn?.click();
    });

    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith('d_model', btn);
    expect(parentClick).not.toHaveBeenCalled();
  });

  it('renders a non-interactive <span> when interactive is false or onSymbolClick is omitted, and forwards custom ariaLabel', () => {
    const { container: c1 } = renderIntoDom(
      <InlineMath text="d_k" interactive ariaLabel="Key dimension" />,
    );
    expect(c1.querySelector('button')).toBeNull();
    const span = c1.querySelector<HTMLSpanElement>('[data-inline-math="true"]');
    expect(span?.tagName).toBe('SPAN');
    expect(span?.getAttribute('aria-label')).toBe('Key dimension');

    const onClick = vi.fn();
    const { container: c2 } = renderIntoDom(
      <InlineMath text="W_i^Q" interactive onSymbolClick={onClick} ariaLabel="Query projection" />,
    );
    const btn = c2.querySelector<HTMLButtonElement>('button[type="button"]');
    expect(btn?.getAttribute('aria-label')).toBe('Query projection');
    act(() => {
      btn?.click();
    });
    expect(onClick).toHaveBeenCalledWith('W_i^Q', btn);
  });

  it('renders malformed unclosed braces safely in React without throwing', () => {
    const { container } = renderIntoDom(<InlineMath text="d_{model" />);
    expect(container.textContent).toBe('dmodel');
    expect(container.querySelector('sub')?.textContent).toBe('model');

    const { container: c2 } = renderIntoDom(<InlineMath text="W_i^{Q" />);
    expect(c2.textContent).toBe('WiQ');
  });

  it('contains zero raw HTML injection sinks in InlineMath.tsx and renders untrusted angle brackets as safe text', () => {
    const forbiddenHtmlSink = ['dangerously', 'SetInnerHTML'].join('');
    expect(inlineMathSource).not.toContain(forbiddenHtmlSink);

    // Malicious HTML-like input must render strictly as inert text nodes, never parsed as HTML
    const { container } = renderIntoDom(<InlineMath text="<img src=x onerror=alert(1)>" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('<img src=x onerror=alert(1)>');
  });
});
