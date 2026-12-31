import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { TextureResource } from '../src/platform/contracts.ts';
import { VectorTiles } from '../src/platform/vector-tiles.ts';

const tile = (handle: number) => ({ handle, width: 8, height: 8, bytes: 256 }) as TextureResource;

test('a tile that stayed keeps its resource, also after frames that painted nothing', () => {
  const tiles = new VectorTiles();
  const first = tiles.get('icon', () => tile(1));
  assert.equal(
    tiles.get('icon', () => assert.fail('asked twice in one paint')),
    first,
  );
  tiles.next();
  assert.equal(
    tiles.get('icon', () => tile(1)),
    first,
  );
  for (let quiet = 0; quiet < 3; quiet++) tiles.next();
  assert.equal(
    tiles.get('icon', () => tile(1)),
    first,
  );
  tiles.next();
  assert.notEqual(
    tiles.get('icon', () => tile(2)),
    first,
    'a tile drawn again is another resource',
  );
});

test('a tile that was not ready asks for one more frame', () => {
  const tiles = new VectorTiles();
  tiles.get('icon', () => undefined);
  assert.equal(tiles.next(), true);
  assert.equal(tiles.next(), false);
  tiles.get('icon', () => tile(1));
  assert.equal(tiles.next(), false);
});

import { nativeImages } from '../src/platform/native-images.ts';
import { CommandRenderer } from '../src/platform/commands.ts';
import { present } from '../src/present.ts';
const options = { assets: { icon: 'fallback' }, vectors: { icon: { path: 'icon.svg', mask: true } } };
test('bundled fallback, tile sizes and command masks', () => {
  const calls: number[] = [];
  const bridge = { loadImage: () => tile(10), releaseImage: (_: number, id: number) => calls.push(id) };
  const fallback = nativeImages(1, bridge, options);
  assert.equal(fallback.get('icon')?.handle, 10);
  fallback.dispose();
  assert.deepEqual(calls, [10]);
  const images = nativeImages(
    1,
    {
      ...bridge,
      loadVector: (_surface, _path, w, h, mask) => {
        assert.ok(mask);
        calls.push(w, h);
        return { ...tile(3), cachedBytes: 512 };
      },
    },
    options,
  );
  assert.equal(images.get('icon'), undefined);
  const icon = present(images.get('icon', 8.1, 7.9), 'images icon');
  assert.equal(images.get('icon', 8, 8), icon);
  images.get('icon', 12, 10);
  assert.deepEqual(calls, [10, 8, 8, 12, 10]);
  assert.equal(images.bytes, 512);
  const commands = new CommandRenderer((frame) => assert.equal(frame.commands[16], -1));
  commands.begin(20, 20, 0);
  commands.image(icon, 0, 0, 8, 8, [0, 0, 1, 1], [1, 1, 1, 1]);
  commands.end();
});

test('pixel images are validated and released exactly once, including disposal', () => {
  const released: number[] = [];
  let next = 0;
  const images = nativeImages(
    1,
    { loadImage: () => tile(9), createImage: () => tile(++next), releaseImage: (_, id) => released.push(id) },
    options,
  );
  assert.throws(() => images.create(new Uint8Array(4), 2, 2));
  const id = images.create(new Uint8Array(256), 8, 8);
  assert.equal(images.get(id)?.handle, 1);
  images.release(id);
  images.release(id);
  assert.equal(images.get(id), undefined);
  images.create(new Uint8Array(256), 8, 8);
  images.invalidate();
  assert.equal(images.bytes, 256);
  images.dispose();
  assert.deepEqual(released, [1, 2]);
});

test('pixel handles cannot alias another root, even if a surface ID is reused', () => {
  const bridge = { loadImage: () => tile(4), createImage: () => tile(2), releaseImage: () => {} };
  const first = nativeImages(1, bridge, options);
  const stale = first.create(new Uint8Array(256), 8, 8);
  first.dispose();
  const second = nativeImages(1, bridge, options);
  const own = second.create(new Uint8Array(256), 8, 8);
  assert.equal(second.get(stale), undefined);
  second.release(stale);
  assert.equal(second.get(own)?.handle, 2);
  second.dispose();
});
