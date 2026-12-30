import { test } from 'vitest';
import assert from 'node:assert/strict';
import { nativeSemantics } from '../src/platform/native-semantics.ts';
import type { SemanticNode } from '../src/platform/host.ts';

test('each native surface sends only changed accessibility snapshots', () => {
  const sent: string[] = [];
  const sync = nativeSemantics((json) => sent.push(json));
  const clip = { x: 0, y: 0, w: 20, h: 12 };
  const node: SemanticNode = {
    key: 1,
    role: 'button',
    label: 'Open',
    clip,
    x: 0,
    y: 0,
    width: 20,
    height: 12,
    opacity: 1,
    disabled: false,
    hidden: false,
    tabIndex: 0,
  };
  sync([]);
  sync([]);
  sync([node]);
  sync([{ ...node }]);
  assert.equal(sent.length, 2);
  clip.x = 0.25;
  sync([node]);
  node.disabled = true;
  sync([node]);
  sync([]);
  nativeSemantics((json) => sent.push(json))([]);
  assert.equal(sent.length, 6);
  assert.equal(JSON.parse(sent[2]!)[0].clip.x, 0.25);
  assert.equal(JSON.parse(sent[3]!)[0].disabled, true);
});

test('a failed native update can be retried', () => {
  let attempts = 0;
  const sync = nativeSemantics(() => {
    if (++attempts === 1) throw new Error('not delivered');
  });
  assert.throws(() => sync([]), /not delivered/);
  sync([]);
  assert.equal(attempts, 2);
});

test('resends an unchanged controlled snapshot after the host mutates an editor', () => {
  const sent: string[] = [];
  const sync = nativeSemantics((json) => sent.push(json));
  sync([]);
  sync.invalidate();
  sync([]);
  sync([]);
  assert.equal(sent.length, 2);
});
