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
        React, layout, text, input and accessibility stay on the page, so new input still waits for it. Motion that is
        already running does not. The worker needs WebGL 2 on an <code>OffscreenCanvas</code> and a graphics card.
        Otherwise today's renderer draws, and <code>rendererInfo.skipped</code> gives a reason such as{' '}
        <code>compositor:no-graphics-card</code>. If a worker fails, a new one takes over on a new canvas. After two
        failures the page draws.
      </p>
      <p>
        The option uses canvas scrolling and cannot share your WebGL <code>context</code>. Regions and layers with a
        text field in them move on the page, as before. With a content security policy, allow your own origin in{' '}
        <code>worker-src</code>, <code>script-src</code> and <code>connect-src</code>, and allow{' '}
        <code>'wasm-unsafe-eval'</code>.
      </p>
    </>
  );
}
