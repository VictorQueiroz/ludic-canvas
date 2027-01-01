import { version } from '../version.ts';

export function Introduction() {
  return (
    <>
      <p className="eyebrow">DOCUMENTATION / VERSION {version}</p>
      <h1>
        Build the interface.
        <br />
        Keep your engine.
      </h1>
      <p className="lead">A practical guide from the first component to a game-driven rendering loop.</p>
      <div className="learning-path" aria-label="Choose a starting point">
        <a href="#project-init">
          <span>01 / START HERE</span>
          <strong>Generate your project</strong>
          <small>A Canvas2D or Three.js world, fonts and controlled HUD.</small>
        </a>
        <a href="#start">
          <span>02 / EXISTING PROJECT</span>
          <strong>Mount your first UI</strong>
          <small>A complete manual setup and working counter.</small>
        </a>
        <a href="/components/">
          <span>03 / COMPOSE CONTROLS</span>
          <strong>Make it your own</strong>
          <small>One set of behaviors, two visual identities.</small>
        </a>
        <a href="/play/">
          <span>04 / PLAY THE EXAMPLES</span>
          <strong>See complete integrations</strong>
          <small>2D and 3D games with their own custom interfaces.</small>
        </a>
      </div>
    </>
  );
}
