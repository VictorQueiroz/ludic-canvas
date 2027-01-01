export function OrbitalRelay() {
  return (
    <>
      <div className="game-heading">
        <div>
          <p className="eyebrow">
            <span className="status-dot" /> PLAYABLE INTEGRATION EXAMPLE
          </p>
          <h1>Orbital Relay</h1>
          <p>
            Collect three cargo pods, cross the debris belt, and deliver them to Relay. Select a beacon to fly there.
            Boost to cross faster. Dock to repair.
          </p>
        </div>
        <a className="text-link" href="https://github.com/VictorQueiroz/ludic-canvas/tree/main/examples/orbital-relay">
          Explore the source ↗
        </a>
      </div>
      <section className="game-frame" aria-label="Orbital Relay mini game">
        <div className="game-toolbar">
          <div>
            <span className="status-dot" />
            <span>LIVE GAME / LUDIC CANVAS UI</span>
          </div>
          <div>
            <label>
              <input id="game-motion" type="checkbox" /> Reduce motion
            </label>
            <button id="game-size" type="button" aria-pressed="false">
              Compact layout
            </button>
          </div>
        </div>
        <div id="game-stage" data-island="">
          <canvas id="game-world" aria-hidden="true" />
          <canvas
            id="game-ui"
            aria-label="Orbital Relay game interface. Select Launch courier to begin. Use Tab and Enter for controls, 1 to 4 for destinations, B to boost, and Escape to pause."
          />
          <p id="game-loading" role="status">
            Loading game and two MSDF font atlases...
          </p>
        </div>
        <div className="game-toolbar">
          <span>YOUR WORLD + YOUR REACT COMPONENTS</span>
          <span id="game-stats">Initializing renderer</span>
        </div>
      </section>
      <section className="game-notes" aria-label="How the integration works">
        <article>
          <h2>One game loop. Two canvases.</h2>
          <p>
            The application owns flight, cargo, collisions, and the Canvas 2D world. A transparent Ludic Canvas overlay
            owns the React HUD. The loop advances the simulation, draws the world, then calls <code>ui.frame(now)</code>
            . React reads snapshots at 10 Hz; the ship keeps moving at the display refresh rate.
          </p>
        </article>
        <article>
          <h2>Two fonts. Separate modules.</h2>
          <p>
            The interface module defines Oxanium for headings and controls. The mission module defines Space Mono for
            telemetry and cargo. Each has its own font configuration and generated atlas. The root combines their{' '}
            <code>FontSource</code> exports. Run <code>npm run fonts:game</code> to regenerate both with the bundled
            CLI.
          </p>
        </article>
        <article>
          <h2>Resize the mission.</h2>
          <p>
            Try Compact layout or resize your window. Nested flex rows, progress bars and tabbed cargo panels become a
            narrow HUD with an on-demand manifest. <code>ResizeObserver</code> gives the game camera and UI the same
            dimensions. Pause menus block background controls, and Tab/Enter use the library's accessibility mirror.
          </p>
        </article>
      </section>
    </>
  );
}
