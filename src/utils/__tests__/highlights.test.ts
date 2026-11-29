// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractRangeTextWithSpanSpacing,
  extractSelectionFromContainer,
} from '../highlights';
import { cleanPdfSelectedText } from '../textCleanup';

const mountedNodes: HTMLElement[] = [];

afterEach(() => {
  while (mountedNodes.length > 0) {
    mountedNodes.pop()?.remove();
  }
  window.getSelection()?.removeAllRanges();
});

function mockRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('highlights multi-span extraction spacing', () => {
  it('inserts spaces/newlines between separate .textLayer spans instead of gluing words', () => {
    const container = document.createElement('div');
    const pageEl = document.createElement('div');
    pageEl.dataset.page = '1';
    pageEl.getBoundingClientRect = () => mockRect(0, 0, 800, 1000);

    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    const spanTitle = document.createElement('span');
    spanTitle.textContent = 'Attention Is All You Need';
    const spanAuthor1 = document.createElement('span');
    spanAuthor1.textContent = 'Ashish Vaswani';
    const spanEmail1 = document.createElement('span');
    spanEmail1.textContent = 'avaswani@google.com';
    const spanAuthor2 = document.createElement('span');
    spanAuthor2.textContent = 'Noam Shazeer';

    textLayer.append(spanTitle, spanAuthor1, spanEmail1, spanAuthor2);
    pageEl.appendChild(textLayer);
    container.appendChild(pageEl);
    document.body.appendChild(container);
    mountedNodes.push(container);

    const rectByText: Record<string, DOMRect> = {
      'Attention Is All You Need': mockRect(200, 100, 260, 20),
      'Ashish Vaswani': mockRect(140, 148, 120, 14),
      'avaswani@google.com': mockRect(140, 166, 150, 13),
      'Noam Shazeer': mockRect(330, 148, 110, 14),
    };

    const origGetClientRects = Range.prototype.getClientRects;
    const origGetBoundingClientRect = Range.prototype.getBoundingClientRect;
    Range.prototype.getClientRects = function (this: Range) {
      const txt = this.toString();
      const hit = rectByText[txt];
      const list = hit ? [hit] : [mockRect(140, 100, 300, 80)];
      return list as unknown as DOMRectList;
    };
    Range.prototype.getBoundingClientRect = function (this: Range) {
      const txt = this.toString();
      return rectByText[txt] ?? mockRect(140, 100, 300, 80);
    };

    try {
      const range = document.createRange();
      range.setStart(spanTitle.firstChild!, 0);
      range.setEnd(spanAuthor2.firstChild!, spanAuthor2.textContent!.length);

      // Verify raw DOM Range.toString() would have glued spans without spaces
      expect(range.toString()).toContain('NeedAshish');
      expect(range.toString()).toContain('google.comNoam');

      const spaced = cleanPdfSelectedText(extractRangeTextWithSpanSpacing(range, pageEl));
      expect(spaced).toBe(
        'Attention Is All You Need Ashish Vaswani avaswani@google.com Noam Shazeer',
      );

      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);

      const extracted = extractSelectionFromContainer(sel, container);
      expect(extracted).not.toBeNull();
      expect(extracted!.pages).toHaveLength(1);
      expect(extracted!.pages[0].text).toBe(
        'Attention Is All You Need Ashish Vaswani avaswani@google.com Noam Shazeer',
      );
    } finally {
      Range.prototype.getClientRects = origGetClientRects;
      Range.prototype.getBoundingClientRect = origGetBoundingClientRect;
    }
  });

  it('preserves same-line kerning splits, repairs hyphen wraps, and avoids CJK gaps across spans', () => {
    const pageEl = document.createElement('div');
    pageEl.dataset.page = '1';
    const s1 = document.createElement('span');
    s1.textContent = 'At';
    const s2 = document.createElement('span');
    s2.textContent = 'tention';
    const s3 = document.createElement('span');
    s3.textContent = 'inter-';
    const s4 = document.createElement('span');
    s4.textContent = 'operable';
    const s5 = document.createElement('span');
    s5.textContent = '神经';
    const s6 = document.createElement('span');
    s6.textContent = '网络';
    pageEl.append(s1, s2, s3, s4, s5, s6);
    document.body.appendChild(pageEl);
    mountedNodes.push(pageEl);

    const rectByText: Record<string, DOMRect> = {
      At: mockRect(100, 100, 16, 14),
      tention: mockRect(116, 100, 48, 14),
      'inter-': mockRect(172, 100, 38, 14),
      operable: mockRect(100, 120, 56, 14),
      神经: mockRect(166, 120, 28, 14),
      网络: mockRect(194, 120, 28, 14),
    };

    const origGetClientRects = Range.prototype.getClientRects;
    Range.prototype.getClientRects = function (this: Range) {
      const hit = rectByText[this.toString()];
      return (hit ? [hit] : []) as unknown as DOMRectList;
    };

    try {
      const range = document.createRange();
      range.setStart(s1.firstChild!, 0);
      range.setEnd(s6.firstChild!, s6.textContent!.length);
      const cleaned = cleanPdfSelectedText(extractRangeTextWithSpanSpacing(range, pageEl));
      expect(cleaned).toBe('Attention interoperable 神经网络');
    } finally {
      Range.prototype.getClientRects = origGetClientRects;
    }
  });
});
