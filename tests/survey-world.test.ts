import * as THREE from 'three';
import { expect, test, vi } from 'vitest';
import { createSurvey } from '../examples/kestrel-survey/src/game.ts';
import { createSurveyWorld } from '../examples/kestrel-survey/src/world.ts';
import { fake } from './support/narrow.ts';

const render = vi.fn<(scene: THREE.Scene) => void>();
vi.mock('three', async (original) => ({
  ...(await original<typeof THREE>()),
  WebGLRenderer: class {
    shadowMap = {};
    render = render;
    setClearColor() {}
    setPixelRatio() {}
    setSize() {}
    dispose() {}
    forceContextLoss() {}
  },
}));

test('survey reuses route buffers and releases instance data on teardown', () => {
  const created = new Set<THREE.BufferAttribute | THREE.InterleavedBufferAttribute>();
  const deleted = new Set<THREE.BufferAttribute | THREE.InterleavedBufferAttribute>();
  const lengths: number[] = [];
  const isLine = (object: THREE.Object3D): object is THREE.Line => object instanceof THREE.Line;
  render.mockImplementation((scene) => {
    scene.traverse((object) => {
      if (object instanceof THREE.InstancedMesh) {
        created.add(object.instanceMatrix);
        object.addEventListener('dispose', () => deleted.add(object.instanceMatrix));
      }
      if (isLine(object)) {
        const { geometry } = object;
        const distances = geometry.getAttribute('lineDistance');
        created.add(distances);
        lengths.push(distances.getX(distances.count - 1));
        geometry.addEventListener('dispose', () => deleted.add(geometry.getAttribute('lineDistance')));
      }
    });
  });
  const world = createSurveyWorld(fake<HTMLCanvasElement>('canvas', { addEventListener() {} }));
  const game = createSurvey();
  game.navigate();
  for (let i = 0; i < 3; i++) {
    game.tick(0.05);
    world.draw({ ...game.read(), lowPower: true }, 320, 200, 0.05);
  }
  world.dispose();
  expect(render).toHaveBeenCalledTimes(3);
  expect(created.size).toBe(2);
  expect(deleted).toEqual(created);
  expect(lengths[2]).toBeLessThan(lengths[0] ?? 0);
});
