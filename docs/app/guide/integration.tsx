import { Code } from '../code.tsx';

export function Integration() {
  return (
    <>
      <p>
        Place the game world and UI in the same positioned parent. The game owns the world canvas; Ludic Canvas draws a
        transparent overlay.
      </p>
      <Code lang="html" title="index.html">{`<div style="position:relative;width:100%;height:480px">
  <canvas id="world" aria-hidden="true"
    style="display:block;width:100%;height:100%"></canvas>
  <canvas id="ui" aria-label="Game interface"
    style="position:absolute;inset:0;width:100%;height:100%"></canvas>
</div>`}</Code>
      <p>
        The loop below assumes your application provides <code>game</code> and <code>Hud</code>. Adapt it to your
        engine, or explore the <a href="/play/">complete courier example</a>.
      </p>
      <Code title="Game-loop recipe">{`const overlayCanvas = document.querySelector<HTMLCanvasElement>('#ui')!;
const ui = await createUI({ canvas: overlayCanvas, autoStart: false });
ui.render(<Hud snapshot={game.snapshot()} onPause={() => game.pause()} />);

function tick(now: number) {
  game.update(now);
  game.draw();
  ui.frame(now);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);`}</Code>
      <p>
        A page or editor that is still most of the time can leave an unchanged root alone. With{' '}
        <code>autoStart: false</code>, <code>ui.frames</code> reports when the next frame would differ from the last
        one: after a React commit, input, a resize, a loaded image or font, and while something moves.
      </p>
      <Code title="Draw on demand">{`let queued = 0;
const stop = ui.frames?.subscribe(() => {
  queued ||= requestAnimationFrame((now) => {
    queued = 0;
    ui.frame(now);
  });
});`}</Code>
      <p>
        The root cannot see new values written into a <code>RectBatch</code> buffer, or a canvas that the page moves
        without resizing. Call <code>ui.frames?.request()</code> after those. <code>ui.frames</code> is available on
        browser roots only.
      </p>
      <p>
        For a large HUD, set <code>maxBackingDimension: 2048</code> in <code>createUI</code> to limit the longer backing
        edge to 2048 pixels. The root first applies <code>maxDpr</code> (default 2), then scales both axes together to
        fit the requested cap and device limits. A 3200 × 800 CSS canvas becomes a 2048 × 512 buffer on a device that
        supports it. Layout and pointer coordinates stay in CSS pixels. Read <code>ui.deviceScale</code> for the next
        frame’s scale without resizing the canvas. The cap is optional, requires a positive integer and does not resize
        engine-owned buffers (<code>manageCanvasSize: false</code>).
      </p>

      <p>
        A transparent overlay canvas is the simplest integration with any browser rendering engine: give the world and
        UI separate canvases in the same positioned container. With default scroll settings use{' '}
        <code>renderer: 'auto'</code> to try WebGL 2 before WebGL 1, or request <code>'webgl2'</code> or{' '}
        <code>'webgl1'</code> to require that version. Omit this option to keep WebGL 1 or use the version of a supplied
        context. The batcher uses core vertex arrays on WebGL 2 and detects <code>OES_vertex_array_object</code> on
        WebGL 1. Without it, the batcher rebinds attributes and resets instancing divisors when available. For shared
        rendering, pass a WebGL 1 or 2 <code>context</code> and call <code>frame()</code> after the game pass. Canvas
        dimensions remain engine-owned by default when a context is supplied.
      </p>
      <p>
        The UI binds the default framebuffer and changes viewport, buffers, shaders, texture bindings, vertex
        attributes, blending and depth/cull/scissor state. It does not snapshot or restore the engine's GL state. Reset
        or invalidate your engine's state cache before its next draw. End transform feedback before the UI pass. The UI
        draws to the default framebuffer only. Use an overlay with non-WebGL renderers.
      </p>
      <p>
        New React renders commit asynchronously. Re-render after game state changes; do not re-render solely to advance
        animations. Call <code>stop()</code> to pause automatic frames and <code>destroy()</code> when leaving a scene.
        Destroying is idempotent and allows the same canvas to be mounted again.
      </p>
    </>
  );
}
