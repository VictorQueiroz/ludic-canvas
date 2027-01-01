import { Code } from '../code.tsx';
import { version } from '../version.ts';
import starter from '../../../examples/starter/main.tsx?raw';

export function Start() {
  return (
    <>
      <p>
        Start with Node 24+, npm, and a browser with WebGL and WebAssembly enabled. The package includes its layout
        module and a default font; your first interface needs no font generation or native toolchain.
      </p>

      <p>
        <a
          className="button secondary"
          href="https://stackblitz.com/fork/github/VictorQueiroz/ludic-canvas/tree/main/examples/first-interface?file=src/main.tsx"
          target="_blank"
          rel="noopener"
        >
          Open the minimal counter in StackBlitz ↗
        </a>{' '}
        Edit one component and try pointer or keyboard input. The standalone project pins a WebContainer-compatible Vite
        version and preserves the package's WASM/font URLs.
      </p>

      <h3>1. Create a project</h3>
      <p>
        Use Vite's React + TypeScript template, then install Ludic Canvas and its supported React version. Keep React
        DOM on the same version as React in the template.
      </p>
      <Code lang="bash" title="Terminal">{`npm create vite@latest my-game-ui -- --template react-ts
cd my-game-ui
npm install ludic-canvas@^${version} react@19.3.1 react-dom@19.3.1`}</Code>

      <p>
        Already have a Vite project with automatic React JSX compilation? Install the package and React 19.3.1, then
        adapt the canvas setup below to your scene. The <code>react-ts</code> template already includes JSX and
        TypeScript configuration.
      </p>

      <h3>2. Replace the entry file</h3>
      <p>
        Replace all of <code>src/main.tsx</code> with this complete example. Keep the template's <code>index.html</code>{' '}
        and <code>vite.config.ts</code>. The code creates a sized canvas and mounts the custom renderer with{' '}
        <code>ui.render()</code>.
      </p>
      <Code title="src/main.tsx">{starter}</Code>

      <h3>3. Run it</h3>
      <Code lang="bash" title="Terminal">{`npm run dev`}</Code>

      <div className="doc-callout">
        <strong>What you should see</strong>
        <p>
          Open the local address printed by Vite. A dark screen shows “Your first game UI”, a score of 0, and a “Collect
          a coin” button. Click it or use Tab and Enter: the score should increase. If the canvas stays blank, start
          with <a href="#troubleshooting">troubleshooting</a>.
        </p>
      </div>

      <p>
        Check the production bundle with <code>npm run build</code>. The starter source is{' '}
        <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/examples/starter/main.tsx">
          included in the repository
        </a>{' '}
        and built against an installed package during CI. Custom fonts, game-loop control and shared rendering can come
        after this first screen.
      </p>

      <p>
        <code>createUI()</code> starts drawing automatically. Leave <code>destroy()</code> for scene teardown; calling
        it immediately after <code>render()</code> removes the interface. Each canvas needs a nonzero CSS size and a
        positioned parent for the input that receives typing.
      </p>

      <a className="next-step" href="#primitives">
        Next: compose your own components →
      </a>
    </>
  );
}
