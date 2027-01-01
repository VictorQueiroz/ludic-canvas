import { Code } from '../code.tsx';

export function SharedHost() {
  return (
    <>
      <p>
        Each root normally has a WebGL context of its own, compiles the same shaders and uploads the same fonts.
        Browsers keep about 16 contexts on a page and drop the oldest, which leaves those canvases blank. For a page
        with many roots, create a host and pass it to each of them.
      </p>
      <Code title="Several roots on one context">{`import { createUI, createUIHost } from 'ludic-canvas';

const host = await createUIHost({
  onSlowFrame: ({ root, ms }) => console.warn(root, 'took', ms, 'ms'),
});
const map = await createUI({ canvas: mapCanvas, host, name: 'map' });
const chat = await createUI({ canvas: chatCanvas, host, name: 'chat' });

map.destroy(); // Only the map.
host.destroy(); // Every root that is left, then the context.`}</Code>
      <p>
        The host owns the context, shaders, fonts, compiled layout module and frame loop. Set <code>renderer</code>,{' '}
        <code>fonts</code> and <code>layout</code> in <code>createUIHost</code>. Each root keeps its own canvas, size,
        images, input, focus, accessibility and <code>onError</code>. A root that throws while drawing stops alone.
        Without a host, roots work as before.
      </p>
      <p>
        The roots share a thread too. A slow one still delays the others; <code>onSlowFrame</code> only says which. It
        reports frames over <code>slowFrameMs</code>, by default 16, and measures layout, text, painting and the copy.
        React renders components between frames, so that time is not included.
      </p>
      <p>
        Every picture is copied to its canvas. The host therefore draws a root only when <code>ui.frames</code> says
        that something changed. Call <code>ui.frames?.request()</code> after a change that the root cannot see, as in{' '}
        <a href="#integration">Game-loop integration</a>. With <code>autoStart: false</code>, call{' '}
        <code>ui.frame()</code> yourself. One root cannot draw inside the frame of another.
      </p>
      <p>
        If the browser takes the context away, every root pauses and keeps its last picture, and all of them draw again
        once it is back. Regions that the browser scrolls are hidden until then.
      </p>
      <p>
        A host cannot be combined with <code>context</code>, <code>compositor</code> or WebGPU; each is an error.
        Browser-native scrolling works. A canvas that has had another context cannot join a host, and one that has been
        in a host cannot get a WebGL context later. For one or two roots a host gains little.
      </p>
    </>
  );
}
