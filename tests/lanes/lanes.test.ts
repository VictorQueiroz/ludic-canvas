import { readFileSync } from 'node:fs';
import { test, expect } from 'vitest';
import { spawn } from '../../src/wasm/lanes/node.ts';
import { createLanes } from '../../src/wasm/lanes/host.ts';
import { matches } from '../../src/wasm/lanes/module.ts';
import type { Port } from '../../src/wasm/lanes/worker.ts';
import { exercise, now, schedule } from './scenarios.ts';

const file = process.env.LUDIC_LANES_WASM;
if (file === undefined) {
  const reason = 'LUDIC_LANES_WASM unset; run npm run platform:test to build and test lanes';
  process.stderr.write(reason + '\n');
  test.skip(reason, () => {});
} else {
  const module = new WebAssembly.Module(readFileSync(file));
  test('inline', async () => await exercise(module, undefined));
  test('Node workers', async () => await exercise(module, spawn));
  test('invalid arguments leave the reactor unchanged', () => {
    const { exports: e } = new WebAssembly.Instance(module);
    if (!matches(e)) throw new Error('Missing lane exports');
    e._initialize();
    expect(e.lc_lane_plan(4, 2, 0, 0)).toBe(-1);
    expect(e.lc_lane_place(1)).toBe(-1);
    expect(e.lc_lane_open(0.5)).toBe(0);
    const id = e.lc_lane_open(0);
    expect(id).toBe(1);
    const ptr = e.lc_lane_reserve(2);
    expect(ptr).toBeGreaterThan(0);
    new Uint8Array(e.memory.buffer, ptr, 2).set([1, 42]);
    expect(e.lc_lane_reserve(-1)).toBe(0);
    expect(e.lc_lane_post(id, 3, 0)).toBe(0);
    expect(e.lc_lane_post(id, 2, Infinity)).toBe(0);
    expect(e.lc_lane_post(id, 2, 1)).toBe(1);
    expect(e.lc_lane_close(1.5)).toBe(0);
    expect(e.lc_lane_turn(NaN)).toBe(0);
    expect(e.lc_lane_drain()).toBe(0);
    expect(e.lc_lane_turn(1)).toBe(1);
    expect(e.lc_lane_drain()).toBe(12);
    const results = e.lc_lane_results();
    expect([...new Uint8Array(e.memory.buffer, results, 12)]).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 42, 0, 0, 0]);
    expect(e.lc_lane_close(id)).toBe(1);
    expect(e.lc_lane_post(id, 2, 2)).toBe(0);
  });
  test('failed spawn is not retried or replaced inline', async () => {
    const errors: Error[] = [];
    const host = createLanes({
      module,
      lanes: 1,
      hardware: 2,
      now,
      schedule,
      onMessage() {},
      onError: (error) => errors.push(error),
      spawn() {
        throw new Error('failed to start');
      },
    });
    try {
      expect(host.start(0)).toBe(0);
      expect(errors).toHaveLength(1);
    } finally {
      await host.destroy();
    }
  });
  test('a failure inside an inline turn is reported and stops its services', async () => {
    const errors: Error[] = [];
    const turns: (() => void)[] = [];
    let time = 0;
    const host = createLanes({
      module,
      lanes: 'inline',
      hardware: 2,
      now: () => time,
      schedule(callback) {
        turns.push(callback);
        return () => {};
      },
      onMessage() {},
      onError: (error) => errors.push(error),
    });
    try {
      const id = host.start(0);
      expect(host.post(id, new Uint8Array())).toBe(true);
      time = NaN;
      for (const turn of turns) turn();
      expect(errors).toHaveLength(1);
      expect(host.post(id, new Uint8Array())).toBe(false);
    } finally {
      await host.destroy();
    }
  });
  test('worker failure stops only its services once', async () => {
    const ports: Port[] = [];
    const errors: Error[] = [];
    const host = createLanes({
      module,
      lanes: 'automatic',
      hardware: 4,
      now,
      schedule,
      onMessage() {},
      onError: (error) => errors.push(error),
      spawn() {
        const port: Port = { post() {}, close() {}, onmessage() {}, onerror() {} };
        ports.push(port);
        return port;
      },
    });
    try {
      const a = host.start(0),
        b = host.start(0),
        c = host.start(0);
      expect(ports).toHaveLength(2);
      ports[0]?.onerror(new Error('died'));
      ports[0]?.onerror(new Error('exit'));
      expect(errors).toHaveLength(1);
      expect([a, b, c].map((id) => host.post(id, new Uint8Array()))).toEqual([false, true, false]);
    } finally {
      await host.destroy();
    }
  });
}
