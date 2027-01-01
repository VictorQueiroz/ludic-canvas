export function Troubleshooting() {
  return (
    <>
      <p>Check the browser console and the Network panel first. The symptom usually points to a small setup issue.</p>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Symptom</th>
              <th>What to check</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Optional engine unavailable</td>
              <td>
                Use matching JS and Wasm from the same installation. Check the response is a Wasm module served as
                application/wasm, not an HTML fallback. See <a href="#runtime-choice">runtime choice and rollback</a>.
              </td>
            </tr>
            <tr>
              <td>Blank canvas</td>
              <td>
                Give the canvas and parent a nonzero CSS width and height. Await <code>createUI()</code>, call{' '}
                <code>ui.render()</code>, and leave the root mounted. With <code>autoStart: false</code>, call{' '}
                <code>ui.frame(now)</code> in your loop.
              </td>
            </tr>
            <tr>
              <td>UI disappears immediately</td>
              <td>
                Call <code>ui.destroy()</code> only when the scene unmounts. It releases the React tree, listeners,
                layout and GPU resources.
              </td>
            </tr>
            <tr>
              <td>JSX errors or an invalid hook call</td>
              <td>
                Use a <code>.tsx</code> file with automatic React JSX compilation. Match React to <code>19.3.1</code>{' '}
                and check <code>npm ls react</code> for duplicate copies. Mount this component tree through{' '}
                <code>ui.render()</code>.
              </td>
            </tr>
            <tr>
              <td>Missing WASM, atlas or image</td>
              <td>
                Look for failed requests. Serve the application through your bundler rather than opening an HTML file
                directly. Check the deployment base path; cross-origin URLs need CORS headers.
              </td>
            </tr>
            <tr>
              <td>Text shows question marks</td>
              <td>
                The active atlas lacks those glyphs. Add the characters or Unicode ranges to the font configuration,
                regenerate, and select the registered <code>fontFamily</code>. See{' '}
                <a href="#font-cli">the font guide</a> for coverage and shaping limits.
              </td>
            </tr>
            <tr>
              <td>Styles do not inherit or match CSS</td>
              <td>
                Set text styles on each <code>Text</code>. Layout follows Yoga flexbox, with no CSS cascade or media
                queries. Use <code>onLayout</code> or a viewport observer to choose a responsive composition.
              </td>
            </tr>
            <tr>
              <td>UI does not reflect game state</td>
              <td>
                React renders commit asynchronously. Re-render after state changes, or subscribe with a hook as in{' '}
                <a href="/play/">Orbital Relay</a>. Calling <code>frame()</code> advances drawing; it does not fetch new
                game state.
              </td>
            </tr>
            <tr>
              <td>WebGL is unavailable</td>
              <td>
                Check that the browser/device permits WebGL, and pass failures through <code>onError</code>. Use{' '}
                <code>renderer: 'auto'</code> to try both WebGL versions on a fresh canvas. A supplied context must
                match the requested version.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p>
        Still stuck? <a href="https://github.com/VictorQueiroz/ludic-canvas/issues/new">Open an issue</a> with the
        package version, browser/OS, console error and a small reproduction. The <a href="/api/">API reference</a> lists
        exact supported properties.
      </p>
    </>
  );
}
