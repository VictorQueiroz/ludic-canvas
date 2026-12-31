import { expect, it } from 'vitest';
import { resourceProbe } from './support/resource-probe.ts';
import { RecordingSurface } from '../src/runtime/engine/surface.ts';
import { RecordingRenderer } from '../src/platform/commands.ts';
it('bounds simultaneous textures and refreshes live replicas without releasing a sibling', () => {
  expect(resourceProbe()).toMatchObject({ peak: 32, bytes: 0, fallbacks: 1 });
});
it('defers destruction during submission and releases every successfully uploaded handle on failure', () => {
  const renderer = new RecordingRenderer();
  renderer.begin(50, 50, 0);
  for (const id of [1, 2])
    renderer.image({ handle: id, width: 2, height: 2, bytes: 16 }, 0, 0, 2, 2, [0, 0, 1, 1], [1, 1, 1, 1]);
  renderer.end();
  const releases: unknown[] = [];
  let fail = true;
  const surface = new RecordingSurface(4, 32, (texture) => {
    if (texture.handle === 2 && fail) throw new Error('Device lost');
    return { texture, release: () => releases.push(texture.handle) };
  });
  const submit = () =>
    surface.submit(
      renderer.frame,
      1,
      () => 1,
      () => {
        surface.dispose();
        expect(releases).toEqual([1]);
      },
      () => {
        throw new Error('unexpected fallback');
      },
    );
  expect(submit).toThrow('Device lost');
  fail = false;
  submit();
  expect(releases).toEqual([1, 1, 2]);
  expect(submit).toThrow('Unavailable');
});
