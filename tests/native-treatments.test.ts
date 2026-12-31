import { it, expect, vi } from 'vitest';
import { nativeCommands, type DrawBridge } from '../src/platform/native-commands.ts';
import { resolveTreatments } from '../src/runtime/treatments.ts';
import { DRAW_COMMAND_STRIDE as stride, DrawOp, RecordingRenderer, RetainedLayerDecoder } from '../src/core.ts';
import { present } from '../src/present.ts';
import { capable, nth } from './support/narrow.ts';

const top = [1, 0, 0, 1] as const,
  bottom = [0, 0, 1, 1] as const;
function shape(radius = 8) {
  return present(
    resolveTreatments(
      {
        corners: { topLeft: { shape: 'round', radius: 4 }, topRight: { shape: 'scoop', radius: 4 } },
        edges: { bottom: { start: { shape: 'flare', radius: 6 }, end: { shape: 'flare', radius }, border: false } },
        borderWidth: 2,
      },
      16,
      16,
      0,
      1,
    ),
    'resolveTreatments()',
  );
}

it('requires independent layer and surface support without changing the legacy ABI', () => {
  for (const drawVersion of [undefined, 1, 2, 3])
    for (const surfaceVersion of [undefined, 0, 1, 2]) {
      const submit = vi.fn<DrawBridge['submit']>();
      const writer = nativeCommands({ drawVersion, surfaceVersion, submit }, 1);
      const enabled = drawVersion === 2 && surfaceVersion === 1;
      expect(typeof writer.surface === 'function').toBe(enabled);
      writer.begin(32, 32, 0);
      if (enabled) present(writer.surface, 'surface')(8, 8, 16, 16, top, top, shape(), 0);
      else writer.rect(8, 8, 16, 16, top, 4);
      writer.end();
      const call = nth(submit.mock.calls, 0);
      expect(call).toHaveLength(drawVersion === 2 ? 7 : 6);
      expect(call[1][11]).toBe(enabled ? shape().flags : 0);
      writer.dispose();
    }
  expect(new RecordingRenderer({ surfaceTreatments: true }).surface).toBeUndefined();
});

it('persists matching silhouettes through layer replay and detects a one-end change', () => {
  const writer = capable(
    new RecordingRenderer({ version: 2, surfaceTreatments: true }),
    'openLayer',
    'surface',
    'closeLayer',
  );
  const decoder = new RetainedLayerDecoder();
  const draw = (radius: number, x: number) => {
    writer.begin(100, 100, 0);
    writer.openLayer(1, {
      x,
      y: 0,
      w: 32,
      h: 32,
      anchorX: 0,
      anchorY: 0,
      opacity: 1,
      translateX: 0,
      translateY: 0,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      cornerRadius: 0,
      clip: false,
    });
    const treatment = shape(radius);
    writer.surface(8, 8, 16, 16, top, top, treatment, 0);
    writer.surface(8, 8, 16, 16, top, bottom, treatment, 0);
    writer.surface(8, 8, 16, 16, top, top, treatment, 2);
    writer.closeLayer();
    writer.end();
    return decoder.decode(writer.frame).commands;
  };
  const first = draw(8, 0);
  const expected = [(1 << 12) | (1 << 10) | (2 << 4) | (2 << 6) | (1 << 2), 4, 4, 6, 8, 8, 2];
  for (const [i, op] of [DrawOp.Rect, DrawOp.Gradient, DrawOp.Ring].entries()) {
    const at = (i + 1) * stride;
    expect(first[at]).toBe(op);
    const start = at + (op === DrawOp.Gradient ? 14 : 11);
    expect([...first.slice(start, start + 7)]).toEqual(expected);
  }
  expect(first[3 * stride + 10]).toBe(2);
  expect(draw(8, 5).slice(stride)).toEqual(first.slice(stride));
  expect(writer.frame.commands[0]).toBe(DrawOp.LayerReuse);
  expect(draw(0, 5)[stride + 15]).toBe(0);
  expect(writer.frame.commands[0]).toBe(DrawOp.LayerOpen);
  writer.dispose();
});

it('validates shape payloads only for version 2', () => {
  const decoder = new RetainedLayerDecoder();
  const writer = capable(new RecordingRenderer({ version: 2, surfaceTreatments: true }), 'surface');
  writer.begin(32, 32, 0);
  writer.surface(8, 8, 16, 16, top, top, shape(), 0);
  writer.end();
  for (const [at, value] of [
    [11, 1],
    [11, 4096.5],
    [11, 8192],
    [11, 1e30],
    [12, -1],
    [13, 10],
    [16, 7],
    [17, -1],
  ] as const) {
    const commands = writer.frame.commands.slice();
    commands[at] = value;
    expect(() => decoder.decode({ ...writer.frame, commands })).toThrow(/surface/);
    expect(decoder.decode({ ...writer.frame, version: 1, commands }).commands).toEqual(commands);
  }
  writer.dispose();
});

it.each(['top', 'right', 'bottom', 'left'] as const)(
  'requires perpendicular stroke padding for open %s flare joins',
  (edge) => {
    const join = edge === 'top' || edge === 'bottom' ? 17 : 16;
    const writer = capable(new RecordingRenderer({ version: 2, surfaceTreatments: true }), 'surface');
    const decoder = new RetainedLayerDecoder();
    const width = 1.5,
      unit = 1.25;
    for (const end of ['start', 'end']) {
      for (const border of [true, false]) {
        const treatment = present(
          resolveTreatments(
            {
              edges: { [edge]: { [end]: { shape: 'flare', radius: 6 }, border } },
              borderWidth: width,
            },
            16,
            16,
            0,
            unit,
          ),
          'resolveTreatments()',
        );
        writer.begin(32, 32, 0);
        writer.surface(8, 8, 16, 16, top, top, treatment, width * unit);
        writer.end();
        const { commands } = writer.frame;
        expect(commands[join]).toBe(border ? 0 : width * unit);
        expect(decoder.decode(writer.frame).commands).toEqual(commands);
        if (border) continue;
        for (const padding of [0, width * unit - 0.125]) {
          const short = commands.slice();
          short[join] = padding;
          expect(() => decoder.decode({ ...writer.frame, commands: short })).toThrow(/surface/);
          expect(decoder.decode({ ...writer.frame, version: 1, commands: short }).commands).toEqual(short);
          short[0] = DrawOp.Rect;
          expect(decoder.decode({ ...writer.frame, commands: short }).commands).toEqual(short);
        }
      }
    }
    writer.dispose();
  },
);
