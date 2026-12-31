import { RecordingRenderer, type DrawFrame } from '../../src/platform/commands.ts';
import type { TextureResource } from '../../src/platform/contracts.ts';
import { RecordingSurface } from '../../src/runtime/engine/surface.ts';
import { nth } from './narrow.ts';

export function resourceProbe() {
  const live = new Set<object>();
  const revisions = new Map<TextureResource, number>();
  function texture(handle: string, mask = false, bytes = 16) {
    return { handle, mask, bytes, width: 2, height: 2 };
  }
  const image = texture('live'),
    font = texture('font'),
    mask = texture('mask', true),
    large = texture('large', false, 64);
  const renderer = new RecordingRenderer();
  const revision = (t: TextureResource) => revisions.get(t) ?? 0;
  const upload = (source: TextureResource) => {
    const handle = { source, version: revision(source) };
    live.add(handle);
    return {
      texture: { ...source, handle },
      release() {
        if (!live.delete(handle)) throw new Error('Double release');
      },
    };
  };
  const first = new RecordingSurface(1, 32, upload),
    second = new RecordingSurface(2, 32, upload);
  const render = (owner: RecordingSurface, sources: TextureResource[], epoch = 0) => {
    renderer.begin(40, 40, 0);
    for (const t of sources) renderer.image(t, 0, 0, 40, 40, [0, 0, 1, 1], [1, 1, 1, 1]);
    renderer.end();
    let calls = 0;
    function check(frame: DrawFrame) {
      ++calls;
      if (
        frame.commands.length !== renderer.frame.commands.length ||
        !frame.commands.every((v, i) => v === renderer.frame.commands[i])
      )
        throw new Error('Changed drawing');
      for (const [i, source] of sources.entries()) {
        const texture = nth(frame.resources, i);
        const handle = texture.handle as { source: TextureResource; version: number };
        if (
          !live.has(handle) ||
          handle.source !== source ||
          handle.version !== revision(source) ||
          texture.mask !== source.mask
        )
          throw new Error('Stale or misrouted upload');
      }
    }
    owner.submit(renderer.frame, epoch, revision, check, (frame) => {
      ++calls;
      if (frame.resources[0] !== large) throw new Error('Unexpected fallback');
    });
    if (calls !== 1) throw new Error('Expected one presentation');
  };
  try {
    render(second, [image]);
    render(first, [image, font]);
    render(first, [image, font]);
    if (first.metrics.uploads !== 2) throw new Error('Redundant upload');
    revisions.set(image, 1);
    render(first, [image, font]);
    render(first, [image, mask]);
    render(first, [font, mask], 1);
    first.invalidate();
    render(first, [font, mask], 1);
    render(first, [large], 1);
    for (let i = 0; i < 64; i++) render(first, [i % 2 ? image : font, mask], 1);
    first.dispose();
    if (live.size !== 1) throw new Error('Root disposal crossed owners');
    render(second, [image]);
    return first.metrics;
  } finally {
    first.dispose();
    second.dispose();
    if (live.size) throw new Error('Leaked replicas');
  }
}
