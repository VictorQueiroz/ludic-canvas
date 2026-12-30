import { expect, it } from 'vitest';
import { revealThroughScrollers } from '../src/runtime/reveal.ts';
import type { HostNode } from '../src/runtime/nodes.ts';

function scroller(range: number, parent?: HostNode) {
  return {
    parent,
    props: { style: { overflow: 'scroll' } },
    box: { h: 800 },
    abs: { y: 0, h: 800 },
    contentHeight: 800 + range,
    scrollY: 0,
    paintedScrollY: 0,
  } as HostNode;
}

for (const range of [100, 800]) {
  it('reveals only the remaining distance after inner scrolling by up to ' + range, () => {
    const outer = scroller(800);
    const inner = scroller(range, outer);
    const field = { parent: inner, abs: { y: 700, h: 40 } } as HostNode;
    revealThroughScrollers(field, 300);
    expect(inner.scrollY).toBe(Math.min(range, 448));
    expect(inner.scrollY + outer.scrollY).toBe(448);
    revealThroughScrollers(field, 300);
    expect(inner.scrollY + outer.scrollY).toBe(448);
  });
}
