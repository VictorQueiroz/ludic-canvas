import { Code } from '../code.tsx';
import { Gallery } from '../interactive/gallery.tsx';

export function Play() {
  return (
    <>
      <div className="play-heading">
        <p className="eyebrow">
          <span className="status-dot" /> PLAYABLE EXAMPLES
        </p>
        <h1>Choose your next world.</h1>
        <p className="lead">
          Two small games. Two rendering engines. Every in-game interface is built with Ludic Canvas.
        </p>
      </div>

      <div className="play-layout">
        <Gallery />
      </div>

      <noscript>
        <p>
          Open <a href="/play/orbital-relay/">Orbital Relay</a> or <a href="/3d/">Kestrel Survey</a> separately.
          JavaScript is required to play.
        </p>
      </noscript>

      <section className="example-integration" data-integration="orbital-relay" aria-labelledby="orbital-integration">
        <p className="eyebrow">INSIDE THE EXAMPLE / 2D</p>
        <h2 id="orbital-integration">How Orbital Relay uses Ludic Canvas.</h2>
        <div className="integration-grid">
          <article>
            <h3>The game owns the world.</h3>
            <p>
              The application draws the ship, cargo, beacons and debris with Canvas 2D. A transparent WebGL 1 canvas
              sits above it. Ludic Canvas owns the HUD, manifest, cargo tabs and pause menu.
            </p>
          </article>
          <article>
            <h3>State flows in. Actions flow out.</h3>
            <p>
              React reads immutable simulation snapshots at 10 Hz. Components call game actions to select a destination,
              boost or pause. Oxanium and Space Mono come from separate interface and mission modules; the UI root
              combines their generated MSDF atlases.
            </p>
          </article>
          <article>
            <h3>One application-owned loop.</h3>
            <p>
              The loop advances the simulation, draws the world and calls <code>ui.frame(now)</code>.{' '}
              <code>ResizeObserver</code> keeps both canvases aligned. Modal scopes isolate pause input, and scene
              teardown destroys the UI root and removes observers and listeners.
            </p>
          </article>
        </div>
        <Code title="2D integration (abridged)">{`const ui = await createUI({
  canvas: overlayCanvas,
  autoStart: false,
  fonts: [interfaceFont, telemetryFont],
});
ui.render(<Hud game={game} width={width} height={height} />);

function frame(now: number) {
  game.tick(deltaSeconds);
  world.draw(game, width, height, reducedMotion); // Application-owned Canvas 2D
  // The game model publishes immutable snapshots at 10 Hz.
  ui.frame(now);
  requestAnimationFrame(frame);
}`}</Code>
        <p>
          <a
            className="text-link"
            href="https://github.com/VictorQueiroz/ludic-canvas/tree/main/examples/orbital-relay"
          >
            Explore the Orbital Relay source ↗
          </a>
        </p>
      </section>

      <section
        className="example-integration"
        data-integration="kestrel-survey"
        aria-labelledby="kestrel-integration"
        hidden
      >
        <p className="eyebrow">INSIDE THE EXAMPLE / 3D</p>
        <h2 id="kestrel-integration">How Kestrel Survey uses Ludic Canvas.</h2>
        <div className="integration-grid">
          <article>
            <h3>Separate renderers, shared dimensions.</h3>
            <p>
              Three.js owns the WebGL 2 scene, rover, terrain, camera and shadows. Ludic Canvas draws the complete
              custom interface in a transparent WebGL 1 overlay. Both renderers receive the same CSS dimensions; they
              use separate graphics contexts.
            </p>
          </article>
          <article>
            <h3>Connect the world to the HUD.</h3>
            <p>
              Three.js projects site positions into CSS-pixel coordinates for canvas labels. Terrain clicks travel
              through the UI input surface to a Three.js raycast. Blocking panels keep their clicks out of world
              navigation. Camera sliders and modal menus use the library's pointer and keyboard semantics. Collection →
              Regional archive opens a 4,000-record VirtualList with logical focus, application-owned selection and
              responsive rows; the three live samples remain a short ordinary list.
            </p>
          </article>
          <article>
            <h3>Keep ownership explicit.</h3>
            <p>
              A plain game model owns navigation and sampling. React reads snapshots at approximately 14 Hz. Feature
              modules define two MSDF font families, composed at <code>createUI</code>. One loop advances bounded
              simulation steps, draws Three.js and frames the UI. Each renderer handles its context recovery and
              disposal.
            </p>
          </article>
        </div>
        <Code title="3D integration (abridged)">{`const world = createSurveyWorld(worldCanvas); // Three.js / WebGL 2
const ui = await createUI({
  canvas: overlayCanvas,
  autoStart: false,
  fonts: [displayFont, telemetryFont],
});
ui.render(<SurveyHud game={game} width={width} height={height}
  onGround={(x, y) => {
    const hit = world.pick(x, y); // CSS pixels -> terrain raycast
    if (hit) game.driveTo(hit.x, hit.z);
  }} />);

function frame(now: number) {
  advanceSurvey(game, deltaSeconds);
  world.draw(game.read(), width, height, deltaSeconds);
  game.publish(world.project()); // 3D positions -> CSS-pixel labels
  ui.frame(now);
  requestAnimationFrame(frame);
}`}</Code>
        <p>
          <a
            className="text-link"
            href="https://github.com/VictorQueiroz/ludic-canvas/tree/main/examples/kestrel-survey"
          >
            Get the standalone Kestrel Survey project ↗
          </a>
        </p>
      </section>

      <p className="gallery-boundary">
        The gallery runs one example at a time in an iframe so each preview owns its game session. The iframe is a
        website preview choice. In your game, mount Ludic Canvas directly beside your renderer, as the example source
        shows.
      </p>
    </>
  );
}
