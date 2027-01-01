import { Batch, Record, Kind, Value } from '../src/runtime/engine/wire.ts';
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { nativeSemantics } from '../src/platform/native-semantics.ts';
import type { SemanticNode } from '../src/platform/host.ts';
import { validateSemantics } from '../src/runtime/nodes.ts';
import { present } from '../src/present.ts';
import { nth } from './support/narrow.ts';

test('each native surface sends only changed accessibility snapshots', () => {
  const sent: ArrayBuffer[] = [];
  const sync = nativeSemantics((packet) => sent.push(packet));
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
  nativeSemantics((packet) => sent.push(packet))([]);
  assert.equal(sent.length, 6);
  const clipUpdate = new DataView(nth(sent, 2));
  assert.equal(Batch.count(clipUpdate, 0), 1);
  assert.equal(Record.key(clipUpdate, Batch.size), 40);
  assert.equal(clipUpdate.getFloat64(Batch.size + Record.size, true), 0.25);
  const disabled = new DataView(nth(sent, 3));
  assert.equal(Batch.count(disabled, 0), 1);
  assert.equal(Record.key(disabled, Batch.size), 10);
  assert.equal(disabled.getUint8(Batch.size + Record.size), 1);
  assert.equal(Record.kind(new DataView(nth(sent, 4)), Batch.size), Kind.Remove);
  assert.equal(Record.kind(new DataView(nth(sent, 5)), Batch.size), Kind.SemanticReset);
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
  const sent: ArrayBuffer[] = [];
  const sync = nativeSemantics((packet) => sent.push(packet));
  sync([]);
  sync.invalidate();
  sync([]);
  sync([]);
  assert.equal(sent.length, 2);
});

test('in-place editor changes, ordering, clearing and reentrant invalidation', () => {
  const sent: DataView[] = [];
  const sync = nativeSemantics((packet) => {
    sent.push(new DataView(packet));
    if (sent.length === 1) sync.invalidate();
  });
  const a: SemanticNode = {
    key: 1,
    role: 'textbox',
    label: 'A',
    x: 1,
    y: 2,
    width: 3,
    height: 4,
    opacity: 1,
    hidden: false,
    disabled: false,
    tabIndex: 0,
    editor: { value: 'one', multiline: false },
  };
  const b = { ...a, key: 2, editor: undefined };
  sync([a, b]);
  sync([a, b]);
  sync([a, b]);
  assert.equal(sent.length, 2);
  assert.equal(Record.kind(nth(sent, 1), Batch.size), Kind.SemanticReset);
  present(a.editor, 'editor').value = '\0😀';
  sync([a, b]);
  const change = nth(sent, 2);
  assert.equal(Batch.count(change, 0), 1);
  assert.equal(Record.key(change, Batch.size), 60);
  assert.equal(Record.value(change, Batch.size), Value.String);
  assert.equal(change.byteLength, Batch.size + Record.size + 6);
  sync([b, a]);
  assert.equal(Batch.count(nth(sent, 3), 0), 2);
  assert.equal(Record.kind(nth(sent, 3), Batch.size), Kind.Insert);
  assert.equal(Record.id(nth(sent, 3), Batch.size), 2);
  delete a.editor;
  sync([b, a]);
  assert.equal(Record.value(nth(sent, 4), Batch.size), Value.Clear);
});

test('link destinations and heading levels are checked before use', () => {
  for (const href of [
    undefined,
    '',
    ' javascript:alert(1)',
    'JaVaScRiPt:x',
    'java\nscript:x',
    '\0javascript:x',
    'data:text/html,x',
    'file:///x',
  ])
    assert.throws(() => validateSemantics({ role: 'link', href }), /href/);
  for (const href of ['#a', '../docs', '/path', 'https://example.org', 'HTTP://example.org'])
    validateSemantics({ role: 'link', href });
  for (const level of [undefined, 0, 1.5, 7, NaN])
    assert.throws(() => validateSemantics({ role: 'heading', level }), /level/);
  assert.throws(() => validateSemantics({ role: 'heading', level: 1, href: '/' }), /href/);
  assert.throws(() => validateSemantics({ role: 'link', level: 1, href: '/' }), /level/);
});

test('semantic v2 sends and clears the destination and heading level', () => {
  const sent: DataView[] = [];
  const sync = nativeSemantics((packet) => sent.push(new DataView(packet)));
  const node = {
    key: 1,
    label: 'Read',
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    opacity: 1,
    disabled: false,
    hidden: false,
    tabIndex: 0,
  };
  sync([{ ...node, role: 'link', href: '/a' }]);
  sync([{ ...node, role: 'link', href: '/b' }]);
  const link = nth(sent, 1);
  assert.equal(Batch.version(link, 0), 2);
  assert.equal(Record.key(link, Batch.size), 21);
  assert.equal(link.getUint16(Batch.size + Record.size + 2, true), 'b'.charCodeAt(0));
  sync([{ ...node, role: 'heading', level: 3 }]);
  const heading = nth(sent, 2);
  const clear = Batch.size + Record.bytes(heading, Batch.size);
  assert.equal(Record.key(heading, clear), 21);
  assert.equal(Record.value(heading, clear), Value.Clear);
  assert.equal(Record.key(heading, clear + Record.size), 22);
  assert.equal(heading.getFloat64(clear + 2 * Record.size, true), 3);
  sync([{ ...node, role: 'button' }]);
  const button = nth(sent, 3);
  assert.equal(Record.value(button, Batch.size + Record.bytes(button, Batch.size)), Value.Clear);
});
