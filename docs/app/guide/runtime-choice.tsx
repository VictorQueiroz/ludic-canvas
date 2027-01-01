import { Code } from '../code.tsx';
import recovery from '../../../docs/recovery.ts?raw';

export function RuntimeChoice() {
  return (
    <>
      <p>
        Keep the default TypeScript renderer, Yoga layout and offline atlases unless you are running a controlled
        comparison. A worker for a motion scene does not move your React tree, input handlers or game loop. Check{' '}
        <code>player.threaded</code> after startup and recovery. It describes canvas ownership, not display latency.
      </p>

      <p>
        Give a dedicated container and its canvas a CSS size. For a library-owned surface, recovery replaces the
        transferred canvas and teardown removes it. For an application canvas, the callback must return a fresh element.
        Cloning preserves attributes, not listeners. Omit the callback and recreate with an application-owned canvas to
        force local playback. The <a href="#motion-study">256-layer study</a> uses the latter ownership model with a
        replacement callback.
      </p>

      <Code lang="typescript" title="Recovering a canvas">
        {recovery}
      </Code>

      <h3>Optional experiments</h3>

      <p>
        In packages exposing <code>ludic-canvas/engine</code>, call <code>prepareEngine</code> once per thread with a
        loader that compiles the matching <code>ludic-canvas/engine.wasm</code>. Inspect <code>mode</code> and{' '}
        <code>reason</code> before attaching to each owned portable layout. The mirror repeats committed changes; it is
        not a production renderer. Destroy the UI before disposing its attachment. Pass no loader on restart to return
        to TypeScript alone.
      </p>

      <p>
        Shaping is unavailable in the published 0.12.0 package. Use only an experimental tarball that exports{' '}
        <code>./shaping</code> and declares the HarfBuzz peer. For single-face horizontal LTR experiments only, install
        the optional <code>harfbuzzjs@1.6.4</code> peer and dynamically import <code>createShaper</code> from{' '}
        <code>ludic-canvas/shaping</code>. Supply a licensed font as an ArrayBuffer. Preserve font, binding and HarfBuzz
        notices. The measured example adds a 444,394-byte module plus JavaScript and a 109,428-byte font. One Chrome 159
        desktop probe took 47.3 ms to initialize; that is not a budget. This does not provide complete bidi, fallback or
        glyph rasterization. Remove the opt-in and use packaged offline atlases to revert.
      </p>
    </>
  );
}
