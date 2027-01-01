import { Code } from '../code.tsx';
import mirror from '../../../docs/mirror.ts?raw';
import recovery from '../../../docs/recovery.ts?raw';
import shaping from '../../../docs/shaping.ts?raw';

export function RuntimeChoice() {
  return (
    <>
      <p>
        Keep the defaults: the TypeScript renderer, Yoga layout and font atlases made ahead of time. No approved
        comparison supports replacing them. Everything below is off until you ask for it, and each part can be removed
        on its own.
      </p>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Option</th>
              <th>Consider it when</th>
              <th>See what you got</th>
              <th>Go back</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <a href="#motion-compositor">Motion scene</a> in a worker
              </td>
              <td>A decorative animation must keep moving while the page is busy</td>
              <td>
                <code>player.threaded</code>, after startup and after recovery
              </td>
              <td>
                Pass your own canvas without <code>recoverCanvas</code>
              </td>
            </tr>
            <tr>
              <td>
                <a href="#compositor-worker">Interface drawn in a worker</a>
              </td>
              <td>Springs and touch coasts must survive long tasks</td>
              <td>
                <code>ui.rendererInfo</code>: <code>backend</code>, and <code>skipped</code> for the reason it was not
                used
              </td>
              <td>
                Remove <code>compositor</code> from <code>createUI</code>
              </td>
            </tr>
            <tr>
              <td>
                <a href="#webgpu">WebGPU</a> or WebGL 2
              </td>
              <td>You have compared it with WebGL 1 on your own devices</td>
              <td>
                <code>ui.rendererInfo</code>
              </td>
              <td>
                Remove <code>renderer</code>
              </td>
            </tr>
            <tr>
              <td>C++ engine mirror</td>
              <td>You want to check commits against the engine. It makes nothing faster</td>
              <td>
                <code>runtime.mode</code> and <code>runtime.reason</code>
              </td>
              <td>
                Pass no loader to <code>prepareEngine</code>
              </td>
            </tr>
            <tr>
              <td>Shaped text</td>
              <td>You need kerned Latin glyph positions for your own renderer</td>
              <td>Whether the shaper loaded</td>
              <td>Remove the import and the HarfBuzz peer</td>
            </tr>
          </tbody>
        </table>
      </div>

      <p>
        A worker does not move your React tree, input handlers or game loop. These values describe which path runs, not
        how soon a frame reaches the display. After any change, destroy the root and create it again on a fresh canvas.
      </p>

      <h3>Who owns the canvas</h3>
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

      <p>
        Do not copy a canvas that a worker is animating into another one, with <code>drawImage</code> or{' '}
        <code>createImageBitmap</code>. Firefox can then freeze the page (
        <a href="https://bugzilla.mozilla.org/show_bug.cgi?id=2102952">Mozilla bug 2102952</a>). This also applies to
        session recorders that read every canvas. Copy it after the motion ends, or draw on the page's thread while you
        need copies. Ludic Canvas never reads its own worker canvas.
      </p>

      <h3>Engine mirror</h3>
      <p>
        The mirror repeats committed changes in <code>engine.wasm</code> (about 82 KB compressed). It is not a
        production renderer: TypeScript still does layout, input and drawing. Use JavaScript and Wasm from the same
        installation. Call <code>attach</code> on each portable layout you own, and destroy that UI before disposing its
        attachment.
      </p>

      <Code lang="typescript" title="Opting in to the engine">
        {mirror}
      </Code>

      <h3>Shaped text</h3>
      <p>
        Install the optional peer <code>harfbuzzjs@1.6.4</code> and supply a font file. Projects that do not import{' '}
        <code>ludic-canvas/shaping</code> never download either. It returns glyph positions; it does not draw them, and
        text in your interface keeps using atlases.
      </p>

      <Code lang="typescript" title="Opting in to shaping">
        {shaping}
      </Code>

      <ul>
        <li>
          <b>Cost.</b> The HarfBuzz module is 444,394 bytes before compression, plus its JavaScript and your font. The
          example font is 109,428 bytes. In one desktop Chrome, starting took 47.3 ms. That is one observation, not a
          budget.
        </li>
        <li>
          <b>License.</b> You need the right to serve the font file itself, not only an atlas made from it. Keep the
          notices of the font, harfbuzzjs (MIT) and HarfBuzz.
        </li>
        <li>
          <b>Limits.</b> One font face and horizontal Latin text. Other scripts, right-to-left text and a fallback font
          throw an error. Keep the atlas path for them.
        </li>
      </ul>

      <h3>Returning to an earlier version</h3>
      <p>
        Pin the exact <code>ludic-canvas</code> version and commit your lockfile. To go back, restore the previous
        manifest and lockfile together, run <code>npm ci</code> and rebuild, so that the JavaScript, Wasm and fonts
        match. If you host those files yourself, restore them in the same deployment.
      </p>
    </>
  );
}
