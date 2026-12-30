import { it, expect } from 'vitest';
import { LightingPointers } from '../src/runtime/lighting-pointers.ts';

const canvas = {} as HTMLElement,
  editor = {} as HTMLElement;
const pointer = (pointerId: number, pointerType: string, type: string, buttons: number, isPrimary = true) =>
  ({ pointerId, pointerType, type, buttons, isPrimary }) as PointerEvent;

it('uses the latest active gesture before hover and drops only the cancelled or detached owner', () => {
  const light = new LightingPointers();
  light.update(canvas, pointer(1, 'mouse', 'pointermove', 0), [10, 12]);
  light.update(editor, pointer(2, 'touch', 'pointerdown', 1), [20, 14]);
  light.update(canvas, pointer(3, 'pen', 'pointerdown', 1), [30, 15]);
  light.update(editor, pointer(4, 'touch', 'pointerdown', 1, false), [40, 16]);
  expect(light.position).toEqual([30, 15]);
  light.update(editor, pointer(2, 'touch', 'pointermove', 1), [25, 17]);
  expect(light.position).toEqual([25, 17]);
  light.release(canvas, pointer(2, 'touch', 'pointerleave', 0));
  expect(light.position).toEqual([25, 17]);
  light.forget(editor);
  expect(light.position).toEqual([30, 15]);
  light.release(canvas, pointer(3, 'pen', 'lostpointercapture', 0));
  expect(light.position).toEqual([10, 12]);
  light.clear();
  expect(light.position).toBeUndefined();
});
it('keeps mouse release under the pointer but not a departed or released touch', () => {
  const light = new LightingPointers();
  light.update(canvas, pointer(1, 'mouse', 'pointerdown', 1), [10, 12]);
  light.update(canvas, pointer(1, 'mouse', 'pointerup', 0), [25, 28]);
  light.release(canvas, pointer(1, 'mouse', 'lostpointercapture', 0));
  expect(light.position).toEqual([25, 28]);
  light.update(editor, pointer(2, 'touch', 'pointerdown', 1), [30, 42]);
  light.release(canvas, pointer(1, 'mouse', 'pointerleave', 0));
  expect(light.position).toEqual([30, 42]);
  light.update(editor, pointer(2, 'touch', 'pointerup', 0), [34, 43]);
  expect(light.position).toBeUndefined();
});
