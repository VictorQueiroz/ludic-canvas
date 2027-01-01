import { MotionStudy } from '../motion-study.tsx';
import { Code } from '../code.tsx';
import { version } from '../version.ts';

export function Home() {
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">
            <span className="status-dot" /> Ludic Canvas / Interface toolkit
          </p>
          <h1>
            React in.
            <br />
            <span>Game UI out.</span>
          </h1>
          <p className="lead">
            Build menus, inventories and HUDs with React. Compose with Yoga and animate retained layers on a separate
            thread.
          </p>
          <div className="actions">
            <a className="button primary" href="/guide/">
              Start building <span>→</span>
            </a>
            <a className="button secondary" href="/api/">
              Explore the API
            </a>
          </div>
          <p className="hero-note">
            <a href="/guide/#motion-study">How the motion study works ↗</a>
          </p>
        </div>
        <MotionStudy />
        <div
          className="hero-system"
          aria-label="Architecture: React components flow into Yoga WASM layout, then WebGL rendering"
        >
          <div className="orbit" />
          <div className="system-title">
            THE RENDERING PIPELINE <span>01—03</span>
          </div>
          <div className="pipeline-step">
            <span className="step-number">01</span>
            <div>
              <strong>Compose</strong>
              <span>React components & hooks</span>
            </div>
            <b>tsx</b>
          </div>
          <div className="pipeline-wire" />
          <div className="pipeline-step">
            <span className="step-number">02</span>
            <div>
              <strong>Arrange</strong>
              <span>Yoga flexbox in WebAssembly</span>
            </div>
            <b>wasm</b>
          </div>
          <div className="pipeline-wire" />
          <div className="pipeline-step">
            <span className="step-number">03</span>
            <div>
              <strong>Draw</strong>
              <span>Batched primitives & MSDF text</span>
            </div>
            <b>gl</b>
          </div>
          <div className="system-foot">
            <span>Retained tree</span>
            <span>One root. Your loop.</span>
          </div>
        </div>
      </section>
      <div className="feature-strip">
        <span>
          <b>04</b> typed primitives
        </span>
        <span>
          <b>CSS-like</b> flex layout
        </span>
        <span>
          <b>MSDF</b> crisp text
        </span>
        <span>
          <b>DOM</b> keyboard mirror
        </span>
      </div>
      <section className="game-showcase" id="game">
        <div className="section-heading">
          <div>
            <p className="eyebrow">A complete game. A small integration.</p>
            <h2>Your cargo. Your call.</h2>
          </div>
          <p>
            Fly a courier through a drifting debris belt.
            <br />
            Every HUD panel, label and control uses Ludic Canvas.
          </p>
        </div>
        <div className="game-embed">
          <iframe
            data-src="/play/orbital-relay/?embed=1"
            title="Orbital Relay: a playable Ludic Canvas mini game"
            loading="lazy"
          />
        </div>
        <div className="game-showcase-foot">
          <p>Canvas 2D world + WebGL UI. Two font families. Responsive panels.</p>
          <a className="text-link" href="/play/">
            Open the game & integration notes →
          </a>
        </div>
      </section>
      <section className="three-example-callout">
        <div>
          <p className="eyebrow">NEW / THREE.JS + LUDIC CANVAS</p>
          <h3>A small rover. A whole new dimension.</h3>
          <p>Explore Kestrel Survey: a procedural 3D world with a completely custom interface.</p>
        </div>
        <a className="button secondary" href="/play/?example=kestrel-survey">
          Play the 3D example →
        </a>
      </section>
      <section className="playground" id="playground">
        <div className="section-heading">
          <div>
            <p className="eyebrow">A working interface, not a screenshot</p>
            <h2>Give it a try.</h2>
          </div>
          <p>
            Every panel below is rendered by the library.
            <br />
            Click the canvas, or Tab into its controls.
          </p>
        </div>
        <div className="demo-shell">
          <div className="demo-toolbar">
            <div role="group" aria-label="Example">
              <button className="example-tab active" data-example="hud" aria-pressed="true">
                Tactical HUD
              </button>
              <button className="example-tab" data-example="menu" aria-pressed="false">
                Pause menu
              </button>
              <button className="example-tab" data-example="inventory" aria-pressed="false">
                Inventory
              </button>
            </div>
            <span className="demo-indicator">
              <span className="status-dot" /> LIVE WEBGL
            </span>
          </div>
          <div className="canvas-wrap">
            <canvas id="demo" aria-label="Interactive UI example" />
            <p id="demo-status" role="status">
              Loading the renderer…
            </p>
          </div>
          <div className="demo-bottom">
            <span>React → Yoga → WebGL</span>
            <label>
              <input id="motion" type="checkbox" /> Reduce motion
            </label>
            <span id="frame-stats">Initializing</span>
          </div>
        </div>
      </section>
      <section className="principles">
        <article>
          <span className="card-number">01 / COMPOSITION</span>
          <h3>The React you know.</h3>
          <p>
            State, effects, context and reusable components. Four primitives become the building blocks of your visual
            language.
          </p>
        </article>
        <article>
          <span className="card-number">02 / CONTROL</span>
          <h3>Make it your own.</h3>
          <p>
            Supply image URLs or an asset catalog. Register your own font atlases, change theme tokens, and drive frames
            from your game loop.
          </p>
        </article>
        <article>
          <span className="card-number">03 / INTEGRATION</span>
          <h3>A small boundary.</h3>
          <p>
            Your simulation owns game state. The interface reads snapshots and calls actions. Use a transparent canvas
            overlay or draw into a WebGL 1 or 2 context.
          </p>
        </article>
      </section>
      <section className="start-section">
        <div>
          <p className="eyebrow">From a canvas to an interface</p>
          <h2>
            A few lines.
            <br />A world of possibilities.
          </h2>
          <p>
            Start with the included font and layout module. Add your game’s identity through composition, assets and
            style.
          </p>
          <a className="text-link" href="/guide/">
            Read the integration guide →
          </a>
        </div>
        <Code>{`import { createUI, View, Text } from 'ludic-canvas';

const ui = await createUI({ canvas });
ui.render(
  <View style={{ padding: 24, gap: 12 }}>
    <Text style={{ fontSize: 28 }}>Ready to play</Text>
    <View onPress={() => console.log('Start game')} label="Start game"
      style={{ padding: 16, background: '#526dff', borderRadius: 8 }}>
      <Text>Start game</Text>
    </View>
  </View>,
);

// Call ui.destroy() when this scene leaves.`}</Code>
      </section>
      <section className="scope-note">
        <h3>A focused browser interface layer.</h3>
        <p>
          Version {version} targets browser games with React 19.3.1 and WebGL 1 or 2. It supports menus, HUDs and
          inventories. Text uses pre-baked glyph atlases and greedy wrapping; complex-script shaping, editable canvas
          text and native engine bindings remain outside the current renderer. Controller adapters can use the root’s
          focus navigation methods. The accessibility mirror covers pressable controls and live announcements, not full
          document semantics. Read the <a href="/guide/#production">production support matrix</a> before choosing it for
          a project.
        </p>
      </section>
    </>
  );
}
