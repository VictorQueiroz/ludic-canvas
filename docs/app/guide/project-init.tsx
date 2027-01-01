import { Code } from '../code.tsx';

export function ProjectInit() {
  return (
    <>
      <p>
        Node 24+ and npm are enough. The initializer creates a new Vite + TypeScript project with a world canvas, a
        transparent Ludic Canvas HUD, controlled buttons and a slider, a licensed font and a configured font pipeline.
      </p>
      <Code lang="bash" title="Create a Canvas2D game">{`npx ludic-canvas@latest init my-game --template canvas2d
cd my-game
npm install
npm run dev`}</Code>

      <p>
        Choose <code>--template three</code> for a Three.js world. Both templates use one application-owned loop and
        separate world/UI canvases. The default directory is <code>ludic-game</code>; the default template is{' '}
        <code>canvas2d</code>. Existing non-empty directories and symlink destinations are rejected. The initializer
        generates files; you choose when to install dependencies.
      </p>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>File</th>
              <th>Responsibility</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>src/main.tsx</code>
              </td>
              <td>Root creation, sizing, the frame loop, HMR and teardown.</td>
            </tr>
            <tr>
              <td>
                <code>src/game.ts</code>
              </td>
              <td>Application-owned simulation and immutable UI snapshots.</td>
            </tr>
            <tr>
              <td>
                <code>src/world.ts</code>
              </td>
              <td>Canvas2D or Three.js drawing and resource disposal.</td>
            </tr>
            <tr>
              <td>
                <code>src/Hud.tsx</code>
              </td>
              <td>Styled components using the public controls.</td>
            </tr>
            <tr>
              <td>
                <code>ludic-canvas.fonts.json</code>
              </td>
              <td>Font source, character coverage and generated output paths.</td>
            </tr>
            <tr>
              <td>
                <code>fonts/Interface.ttf</code>
              </td>
              <td>
                Bundled Barlow Condensed SemiBold; license in <code>fonts/OFL.txt</code>.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p>
        Open Vite's local address. A moving world appears behind the HUD. Pause, resume and reset it, and change
        simulation speed using pointer or keyboard. <code>npm run build</code> generates fonts, checks TypeScript and
        creates <code>dist/</code>. The production base is relative, and the atlas/metrics use imported asset URLs for
        deployments under a URL prefix.
      </p>
      <p>
        Replace the font with your own licensed TTF/OTF/WOFF/WOFF2 file and edit the configuration. <code>predev</code>{' '}
        and <code>prebuild</code> regenerate only when inputs change. See the <a href="#font-cli">font CLI reference</a>{' '}
        and <a href="/components/">component catalogue</a>. Already have a game? Use the manual canvas setup below.
      </p>
    </>
  );
}
