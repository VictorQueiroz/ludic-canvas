import { Code } from '../code.tsx';

export function CompositorWorker() {
  return (
    <>
      <p>
        Experimental. Springs on layers, touch coasts and smooth scroll steps can keep moving while your code keeps the
        page busy.
      </p>
      <Code title="Opting in to the worker">{`const ui = await createUI({ canvas, compositor: true });
console.log(ui.rendererInfo);`}</Code>
      <p>
        React, layout, text and input stay on the page, so new input still waits for it. Motion that is already running
        does not. The worker needs WebGL 2 on an <code>OffscreenCanvas</code> and a graphics card. Otherwise today's
        renderer draws, and <code>rendererInfo.skipped</code> gives a reason such as{' '}
        <code>compositor:no-graphics-card</code>. If a worker fails, a new one takes over on a new canvas. After two
        failures the page draws.
      </p>
      <p>
        A moving layer that contains text fields is drawn on a canvas of its own, and the browser moves that canvas and
        the fields together. Typing, composition and the caret continue in a field that moves. The page moves such a
        layer, as before, while another visible part of the interface is drawn over it, while another layer inside it
        that has fields moves as well, if it has a <code>backdropBlur</code>, or if its canvas would need more than 16
        MB. If its way leads under something else, the fields and the pixels move separately, and can be a frame or two
        apart.
      </p>
      <p>
        The option uses canvas scrolling and cannot share your WebGL <code>context</code>. Scroll regions with a text
        field in them move on the page. With a content security policy, allow your own origin in <code>worker-src</code>
        , <code>script-src</code> and <code>connect-src</code>, and allow <code>'wasm-unsafe-eval'</code>.
      </p>
    </>
  );
}
