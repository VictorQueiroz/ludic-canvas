import { editingGuide } from './docs-editing.mjs';
import { selectionPage } from './docs-selection.mjs';
import { portabilityGuide } from './docs-portability.mjs';
import { inputGuide, inputPage } from './docs-input.mjs';
import { typographyGuide } from './docs-typography.mjs';
import { virtualizationGuide } from './docs-virtualization.mjs';
import { scrollingGuide } from './docs-scrolling.mjs';
import { imageUpdatesGuide } from './docs-image-updates.mjs';
import { performancePage } from './docs-performance.mjs';
import { nativeScrollPage } from './docs-native-scroll.mjs';
import { surveyPage } from './docs-3d.mjs';
import { playPage } from './docs-play.mjs';
import { componentsPage } from './docs-components.mjs';
import { productionGuide, controlRecipes } from './docs-production.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import packageJson from '../package.json' with { type: 'json' };

import { createCodeRenderer } from './docs-code.mjs';
import { gettingStarted, projectInit, troubleshooting } from './docs-guide.mjs';

const { code, apiCode, dispose } = await createCodeRenderer();
const { version } = packageJson;
mkdirSync('docs/public', { recursive: true });
writeFileSync('docs/public/font-atlas.schema.json', readFileSync('font-atlas.schema.json'));
const nav = (/** @type {string} */ active) =>
  `<a class="brand" href="/"><span class="mark">lc</span> Ludic Canvas<span class="version">${version}</span></a><nav aria-label="Main navigation"><a ${active === 'home' ? 'aria-current="page"' : ''} href="/">Overview</a><a ${active === 'guide' ? 'aria-current="page"' : ''} href="/guide/">Guide</a><a ${active === 'components' ? 'aria-current="page"' : ''} href="/components/">Components</a><a ${active === 'api' ? 'aria-current="page"' : ''} href="/api/">API reference</a><a ${active === 'play' ? 'aria-current="page"' : ''} href="/play/">Play</a><a ${active === 'performance' ? 'aria-current="page"' : ''} href="/performance/">Performance</a><a href="https://github.com/VictorQueiroz/ludic-canvas">GitHub <span aria-hidden="true">↗</span></a></nav>`;
/** @typedef {{ path: string; main?: string; script?: string; styles?: string[]; nav?: string; game?: boolean }} Route */
/** @satisfies {Record<string, Route>} */
const routes = {
  home: { path: '', main: 'home', script: '/main.tsx' },
  guide: { path: 'guide/' },
  api: { path: 'api/' },
  input: { path: 'input/', script: '/input/main.ts' },
  selection: { path: 'selection/', script: '/selection/main.tsx', nav: 'guide' },
  components: {
    path: 'components/',
    main: 'components-document',
    styles: ['/components/style.css'],
    script: '/components/main.tsx',
  },
  performance: {
    path: 'performance/',
    main: 'performance-document',
    styles: ['/performance/style.css'],
    script: '/performance/main.ts',
  },
  nativeScroll: {
    path: 'native-scroll/',
    main: 'native-scroll-document',
    styles: ['/native-scroll/style.css'],
    script: '/native-scroll/main.tsx',
    nav: 'performance',
  },
  play: { path: 'play/', main: 'play-document', styles: ['/play/gallery.css'], script: '/play/gallery.ts' },
  orbital: {
    path: 'play/orbital-relay/',
    main: 'game-document',
    styles: ['/play/game.css'],
    script: '/play/main.tsx',
    game: true,
    nav: 'play',
  },
  '3d': {
    path: '3d/',
    main: 'game-document survey-document',
    styles: ['/play/game.css', '/3d/scene.css'],
    script: '/3d/main.ts',
    game: true,
    nav: 'play',
  },
};
/**
 * @param {string} title
 * @param {keyof typeof routes} active
 * @param {string} content
 */
const layout = (title, active, content, aside = '') => {
  /** @type {Route} */
  const route = routes[active];
  return `<!doctype html><html lang="en" class="painting"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Ludic Canvas</title><meta name="description" content="Build React interfaces for browser games with Yoga WebAssembly layout and WebGL rendering. Guides, interactive examples and a generated TypeScript API reference."><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="canonical" href="https://libraries.ludic-canvas.victorqueiroz.dev/${route.path}"><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/canvas/surface.css">${(route.styles ?? []).map((href) => `<link rel="stylesheet" href="${href}">`).join('')}</head><body class="${route.game ? 'game-page' : ''}"><a class="skip" href="#main">Skip to content</a><header>${nav(route.nav ?? active)}</header>${aside ? `<div class="document-layout"><aside aria-label="On this page"><details class="page-toc" open><summary>On this page</summary><div>${aside}</div></details></aside>` : ''}<main id="main" class="${route.main ?? 'document'}">${content}</main>${aside ? '</div>' : ''}<footer><span>Made by <a href="https://github.com/VictorQueiroz">Victor Queiroz</a></span><span>MIT licensed · React 19 · WebGL 1 · Yoga WASM</span></footer><script type="module" src="/enhance.ts"></script>${route.script ? `<script type="module" src="${route.script}"></script>` : ''}</body></html>`;
};
const quickstart = `import { createUI, View, Text } from 'ludic-canvas';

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

// Call ui.destroy() when this scene leaves.`;
const surveyCallout =
  '<section class="three-example-callout"><div><p class="eyebrow">NEW / THREE.JS + LUDIC CANVAS</p><h3>A small rover. A whole new dimension.</h3><p>Explore Kestrel Survey: a procedural 3D world with a completely custom interface.</p></div><a class="button secondary" href="/play/?example=kestrel-survey">Play the 3D example →</a></section>';
const gameShowcase =
  '<section class="game-showcase" id="game"><div class="section-heading"><div><p class="eyebrow">A complete game. A small integration.</p><h2>Your cargo. Your call.</h2></div><p>Fly a courier through a drifting debris belt.<br>Every HUD panel, label and control uses Ludic Canvas.</p></div><div class="game-embed"><iframe data-src="/play/orbital-relay/?embed=1" title="Orbital Relay: a playable Ludic Canvas mini game" loading="lazy"></iframe></div><div class="game-showcase-foot"><p>Canvas 2D world + WebGL UI. Two font families. Responsive panels.</p><a class="text-link" href="/play/">Open the game &amp; integration notes →</a></div></section>';
const motionStudy = `<figure class="motion-study" hidden>
<canvas id="motion-study" width="768" height="672" role="img" aria-label="A ring of thin blades folds into a wave and a trefoil knot."></canvas>
<figcaption><div>Motion study <span>256 layers</span></div>
<div role="group" aria-label="Motion controls"><button data-pose="0">Orbit</button><button data-pose="1">Wave</button><button data-pose="2">Knot</button><button data-play>Play motion</button></div></figcaption>
</figure>`;
const home = `<section class="hero"><div class="hero-copy"><p class="eyebrow"><span class="status-dot"></span> Ludic Canvas / Interface toolkit</p><h1>React in.<br><span>Game UI out.</span></h1><p class="lead">Build menus, inventories and HUDs with React. Compose with Yoga and animate retained layers on a separate thread.</p><div class="actions"><a class="button primary" href="/guide/">Start building <span>→</span></a><a class="button secondary" href="/api/">Explore the API</a></div><p class="hero-note"><a href="/guide/#motion-study">How the motion study works ↗</a></p></div>${motionStudy}<div class="hero-system" aria-label="Architecture: React components flow into Yoga WASM layout, then WebGL rendering"><div class="orbit"></div><div class="system-title">THE RENDERING PIPELINE <span>01—03</span></div><div class="pipeline-step"><span class="step-number">01</span><div><strong>Compose</strong><span>React components & hooks</span></div><b>tsx</b></div><div class="pipeline-wire"></div><div class="pipeline-step"><span class="step-number">02</span><div><strong>Arrange</strong><span>Yoga flexbox in WebAssembly</span></div><b>wasm</b></div><div class="pipeline-wire"></div><div class="pipeline-step"><span class="step-number">03</span><div><strong>Draw</strong><span>Batched primitives & MSDF text</span></div><b>gl</b></div><div class="system-foot"><span>Retained tree</span><span>One root. Your loop.</span></div></div></section><div class="feature-strip"><span><b>04</b> typed primitives</span><span><b>CSS-like</b> flex layout</span><span><b>MSDF</b> crisp text</span><span><b>DOM</b> keyboard mirror</span></div>${gameShowcase}${surveyCallout}<section class="playground" id="playground"><div class="section-heading"><div><p class="eyebrow">A working interface, not a screenshot</p><h2>Give it a try.</h2></div><p>Every panel below is rendered by the library.<br>Click the canvas, or Tab into its controls.</p></div><div class="demo-shell"><div class="demo-toolbar"><div role="group" aria-label="Example"><button class="example-tab active" data-example="hud" aria-pressed="true">Tactical HUD</button><button class="example-tab" data-example="menu" aria-pressed="false">Pause menu</button><button class="example-tab" data-example="inventory" aria-pressed="false">Inventory</button></div><span class="demo-indicator"><span class="status-dot"></span> LIVE WEBGL</span></div><div class="canvas-wrap"><canvas id="demo" aria-label="Interactive UI example"></canvas><p id="demo-status" role="status">Loading the renderer…</p></div><div class="demo-bottom"><span>React → Yoga → WebGL</span><label><input id="motion" type="checkbox"> Reduce motion</label><span id="frame-stats">Initializing</span></div></div></section><section class="principles"><article><span class="card-number">01 / COMPOSITION</span><h3>The React you know.</h3><p>State, effects, context and reusable components. Four primitives become the building blocks of your visual language.</p></article><article><span class="card-number">02 / CONTROL</span><h3>Make it your own.</h3><p>Supply image URLs or an asset catalog. Register your own font atlases, change theme tokens, and drive frames from your game loop.</p></article><article><span class="card-number">03 / INTEGRATION</span><h3>A small boundary.</h3><p>Your simulation owns game state. The interface reads snapshots and calls actions. Use a transparent canvas overlay or draw into a WebGL 1 or 2 context.</p></article></section><section class="start-section"><div><p class="eyebrow">From a canvas to an interface</p><h2>A few lines.<br>A world of possibilities.</h2><p>Start with the included font and layout module. Add your game’s identity through composition, assets and style.</p><a class="text-link" href="/guide/">Read the integration guide →</a></div>${code(quickstart)}</section><section class="scope-note"><h3>A focused browser interface layer.</h3><p>Version ${version} targets browser games with React 19.3.1 and WebGL 1 or 2. It supports menus, HUDs and inventories. Text uses pre-baked glyph atlases and greedy wrapping; complex-script shaping, editable canvas text and native engine bindings remain outside the current renderer. Controller adapters can use the root’s focus navigation methods. The accessibility mirror covers pressable controls and live announcements, not full document semantics. Read the <a href="/guide/#production">production support matrix</a> before choosing it for a project.</p></section>`;
const guideSections = [
  ['project-init', 'Generate a game project', projectInit(code, version)],
  ['start', 'Your first interface', gettingStarted(code, version)],
  [
    'architecture',
    'Architecture',
    `<div class="architecture-line"><b>React</b><span>→</span><b>Retained nodes</b><span>→</span><b>Yoga WASM</b><span>→</span><b>WebGL</b></div><p>The React reconciler owns a retained host tree. Each host node owns a Yoga layout node. After layout, boxes are read in one batch from WebAssembly memory. The painter traverses the tree, animates visual values and sends primitive quads to a WebGL batch. Pointer input hit-tests the most recently painted frame. A separate DOM mirror provides keyboard controls.</p><p>The package owns UI infrastructure. Applications own domain models, state, persistence, audio, scene effects and asset catalogs. Feed immutable view data into components and pass actions back to the simulation. The library has no game-state schema or ECS dependency.</p><p>The native layout ABI is versioned and checked at load. The custom React host config is kept internal and paired with an exact supported React version because <a href="https://github.com/facebook/react/tree/main/packages/react-reconciler">react-reconciler has an unstable API</a>.</p>`,
  ],
  [
    'runtime-choice',
    'Choosing a runtime and recovering a canvas',
    `<p>Keep the default TypeScript renderer, Yoga layout and offline atlases unless you are running a controlled comparison. A worker for a motion scene does not move your React tree, input handlers or game loop. Check <code>player.threaded</code> after startup and recovery. It describes canvas ownership, not display latency.</p>
    <p>Give a dedicated container and its canvas a CSS size. For a library-owned surface, recovery replaces the transferred canvas and teardown removes it. For an application canvas, the callback must return a fresh element. Cloning preserves attributes, not listeners. Omit the callback and recreate with an application-owned canvas to force local playback. The <a href="#motion-study">256-layer study</a> uses the latter ownership model with a replacement callback.</p>
    ${code(readFileSync('docs/recovery.ts', 'utf8'), 'typescript', 'Recovering a canvas')}
    <h3>Optional experiments</h3>
    <p>In packages exposing <code>ludic-canvas/engine</code>, call <code>prepareEngine</code> once per thread with a loader that compiles the matching <code>ludic-canvas/engine.wasm</code>. Inspect <code>mode</code> and <code>reason</code> before attaching to each owned portable layout. The mirror repeats committed changes; it is not a production renderer. Destroy the UI before disposing its attachment. Pass no loader on restart to return to TypeScript alone.</p>
    <p>Shaping is unavailable in the published 0.12.0 package. Use only an experimental tarball that exports <code>./shaping</code> and declares the HarfBuzz peer. For single-face horizontal LTR experiments only, install the optional <code>harfbuzzjs@1.6.4</code> peer and dynamically import <code>createShaper</code> from <code>ludic-canvas/shaping</code>. Supply a licensed font as an ArrayBuffer. Preserve font, binding and HarfBuzz notices. The measured example adds a 444,394-byte module plus JavaScript and a 109,428-byte font. One Chrome 159 desktop probe took 47.3 ms to initialize; that is not a budget. This does not provide complete bidi, fallback or glyph rasterization. Remove the opt-in and use packaged offline atlases to revert.</p>`,
  ],
  [
    'motion-study',
    'Inside the motion study',
    `<p>On the <a href="/">overview</a>, choose Orbit, Wave or Knot to pause on a shape. Each blade is a rounded rectangle. A single timeline moves all 256 by interpolating translation, scale and rotation. Staggered holds ripple through each change of shape.</p>
    <p>Give the compositor a fresh canvas, separate from your UI root. A supplied canvas stays local unless you pass a recoverCanvas callback. Pass { container } instead to let the library create and recover its own canvas. Resize the surface with its container, pause offscreen, and destroy it on teardown. A transferred canvas cannot be reused.</p>
    ${code(
      `import { createMotionCompositor } from 'ludic-canvas';

const player = createMotionCompositor(canvas, {
  width: 240, height: 180, loop: true,
  layers: [{ id: 0, x: 120, y: 90, width: 128, height: 3, background: '#c3f185' }],
  timeline: { type: 'step', tracks: [{
    layer: 0, property: 'rotation', from: 0, to: Math.PI,
    spec: { type: 'timing', curve: 'linear', duration: 3000 },
  }] },
});
player.resize(canvas.clientWidth, canvas.clientHeight, devicePixelRatio);
// On teardown: player.destroy();`,
      'typescript',
      'One blade',
    )}
    <p><a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/study.ts">Read the full timeline source ↗</a></p>`,
  ],
  ['portability', 'Experimental native hosts', portabilityGuide(code)],
  [
    'primitives',
    'Compose primitives',
    `<p><code>View</code> lays out and paints panels, gradients, borders, glows and fill meters. <code>Text</code> measures and draws MSDF glyphs. <code>Image</code> loads raster images or rasterizes SVGs with cover/contain/fill fitting. <code>Line</code> draws solid or marching dashed connections.</p>${code(`<View style={{ flexDirection: 'row', gap: 16, padding: 20 }}>
  <Image src="portrait" style={{ width: 72, height: 72, borderRadius: 12 }} />
  <View style={{ flex: 1, gap: 8 }}>
    <Text style={{ fontSize: 24 }}>Pilot</Text>
    <View fill={0.7} fillColor="#72dfbb" transition={200}
      style={{ height: 8, background: '#243247', borderRadius: 4 }} />
  </View>
</View>`)}<p>For a known amount of work, give <code>progressBar</code> or <code>progressRing</code> a fraction between 0 and 1. The two indicators track their own values and share the <code>transition.progress</code> setting. Without a transition, changes take 200 ms. Use <code>transition={0}</code> for immediate updates.</p>${code(`<View progressBar={{ value: 0.7 }} style={{ width: 160, height: 6, background: '#243247' }} />
<View progressRing={{ width: 3 }} style={{ width: 32, height: 32 }} />`)}<p>Omitting the value shows ongoing work. The bar sweeps every four seconds or pulses in place under reduced motion. The ring turns in place every 900 ms, including under reduced motion. An animation scale of zero stops both. These indicators draw on the root frame clock; manual loops must keep calling <code>frame()</code>. Supply a separate text label or announcement for the progress state.</p><p>Browser renderers shade each arc as one shape. Native draw version 2 hosts can advertise <code>arcVersion: 1</code> to stroke arcs directly after layer transforms. On a Ring with zero shape header, fields 12 and 13 then specify start and positive clockwise sweep in degrees; zero sweep keeps the ordinary ring. Portable renderers without <code>arc</code> receive standard ring and rectangle commands. Partial arcs use disjoint scanlines, with coarser sampling above 254 device pixels to bound work.</p><p>Use ordinary React components and hooks to compose buttons, panels and screens. Host refs expose internal nodes and are not part of the supported public API. Plain strings belong inside <code>Text</code>. Images are referenced through their <code>src</code> property.</p>`,
  ],
  [
    'layout',
    'Layout & styling',
    `<p>Layout follows Yoga flexbox, rather than browser CSS. Dimensions accept numbers in CSS pixels, percentage strings and <code>'auto'</code>. Supported properties include flex direction, alignment, wrapping, grow/shrink, absolute positioning, min/max size, margin, padding and gap. The default direction is a column. See <a href="/api/#LayoutStyle">LayoutStyle</a> for the complete supported surface.</p><p>Colors currently accept hexadecimal strings (<code>#rgb</code>, <code>#rrggbb</code>, <code>#rrggbbaa</code>) and <code>rgb()</code>/<code>rgba()</code>. Named colors and CSS variables are not supported. Text style is set on each Text node and does not inherit from View. There is no browser cascade.</p><p>Use <code>overflow: 'hidden'</code> for rectangular scissor clipping and <code>overflow: 'scroll'</code> for vertical wheel/touch scrolling. Border radius rounds a node's own background and images; child clipping remains rectangular. Scale and translation propagate through descendants; visual transforms do not reflow Yoga layout. Clips remain axis-aligned. <code>zIndex</code> controls sibling paint order.</p><p><code>onLayout</code> is queued after layout and reports the local box in CSS pixels. Avoid feedback loops that continuously resize the same node. <code>transition</code> and <code>enter</code> durations are milliseconds; line animation speed uses pixels per second. To animate translation separately from other changes, use <code>transition={{ translateX: { duration: 160, curve: 'linear' }, opacity: 'platform' }}</code>. Omitted channels change immediately. The painter supports opacity, translation, uniform scale, border radius, background, border color, text color, tint, fill and image mix. Use scalar keyframes for numbers and RGBA keyframes for colors. A mismatched channel changes immediately. Set the root <code>motion</code> option to customize the platform duration, curve, spring and animation scale. A scale of zero disables transitions and entry animations.</p>`,
  ],
  [
    'assets',
    'Images & fonts',
    `${code(`const ui = await createUI({
  canvas,
  assets: {
    portrait: { url: '/images/pilot.webp' },
    emblem: { url: '/images/emblem.svg', kind: 'vector', width: 128, height: 128 },
  },
  fonts: [
    { name: 'interface', atlas: '/fonts/interface.png', metrics: '/fonts/interface.json' },
  ],
});
await ui.preloadImages(['portrait', 'emblem']);`)}<p>Omit <code>assets</code> to use image URLs directly. Alternatively pass a resolver function that maps an identifier to image metadata. Unknown catalog identifiers render no image; explicit preloading rejects unknown identifiers. Failed requests call <code>onError</code> and cause preloads to reject. Clear failed or changed entries with <code>invalidateImages(ids)</code> before retrying or loading replacement content. Fetches and decoded uploads are root-owned and disposed when it is destroyed.</p>${imageUpdatesGuide(code)}${typographyGuide(code)}<p>Generate custom atlases with the <a href="#font-cli">packaged font CLI</a>. It uses the bundled WASI compiler and works without CMake, FreeType installation, native executables or network access. Font licenses remain with their fonts. Native tools are needed only to rebuild the compiler itself.</p><p>The texture budget is a soft LRU budget. Recently visible textures remain resident even if they exceed it. SVGs are quantized and rasterized at the requested pixel size. Cross-origin image and font URLs require CORS headers.</p>`,
  ],
  [
    'font-cli',
    'Font atlas CLI',
    `${version === '0.1.0' ? '<p><strong>Upcoming in 0.2.0:</strong> the published 0.1.0 GitHub package does not include this CLI. The implementation is on main and its minor Changesets release is pending. To use it before publication, clone the repository, run npm ci and npm pack, and install that local tarball.</p>' : ''}
<p>The installed package exposes <code>ludic-canvas fonts</code>. Node 24+ runs a bundled, offline WebAssembly compiler containing FreeType, Brotli and msdf-atlas-gen. TTF, OpenType CFF/OTF, WOFF and WOFF2 outline fonts are supported; collections and bitmap-only fonts are outside this release.</p>
<h3>1. Create a configuration</h3>${code('npx ludic-canvas fonts --init', 'bash', 'Terminal')}
<p>Edit <code>ludic-canvas.fonts.json</code> and set your font paths. Every path is relative to this configuration file.</p>${code(
      JSON.stringify(
        {
          $schema: 'https://libraries.ludic-canvas.victorqueiroz.dev/font-atlas.schema.json',
          output: 'public/fonts',
          charset: '[0x20, 0x7E]',
          fonts: [
            { name: 'interface', source: 'fonts/Interface.woff2', size: 48, distanceRange: 6, characters: 'áéíóúçãõ…' },
          ],
        },
        null,
        2,
      ),
      'json',
      'ludic-canvas.fonts.json',
    )}
<h3>2. Generate and register</h3>${code('npx ludic-canvas fonts --config ludic-canvas.fonts.json', 'bash', 'Terminal')}
<p>This creates <code>interface.png</code>, <code>interface.json</code> and <code>font-atlas-manifest.json</code>. The manifest stores content hashes for caching and uses relative output names. The font name <code>font-atlas-manifest</code> is reserved, including case variants, to prevent a filename collision. Register the generated files through the existing fonts option:</p>${code(`const ui = await createUI({
  canvas,
  fonts: [{ name: 'interface', atlas: '/fonts/interface.png', metrics: '/fonts/interface.json' }],
});`)}
<p>For deployments under a URL prefix, include your application's base path in those URLs. The source TTF/OTF/WOFF files are not needed by the browser.</p>
<h3>3. Integrate with development and builds</h3>${code(
      JSON.stringify(
        {
          scripts: {
            'fonts:build': 'ludic-canvas fonts --config ludic-canvas.fonts.json',
            predev: 'npm run fonts:build',
            dev: 'vite',
            prebuild: 'npm run fonts:build',
            build: 'vite build',
          },
        },
        null,
        2,
      ),
      'json',
      'package.json',
    )}
<p>Unchanged sources, configuration and compiler bytes reuse cached output. Modified or damaged PNG/JSON files are regenerated. <code>--force</code> always regenerates. A failure in any face leaves existing output files unchanged; successful generations replace the configured files but do not delete old fonts removed from configuration.</p>
<h3>Configuration reference</h3>
<p><code>size</code> is atlas pixels per em (8–128, default 48), independent of runtime fontSize. <code>distanceRange</code> is the distance range in atlas pixels (1–32, default 6). <code>charset</code> uses msdf-atlas-gen expressions, such as <code>[0x20, 0x7E], [0xA0, 0xFF]</code>. A font-level charset overrides the configuration default. <code>characters</code> adds literal Unicode characters. Space and <code>?</code> are always included. Missing requested characters fail with their Unicode codepoints; runtime text outside the generated set uses the fallback.</p>
<p>Variable fonts accept four-character axis tags: <code>"variations": { "wght": 600 }</code>. Unknown axes and values outside the font's axis range fail. Each face name must contain 1–64 ASCII letters, digits, hyphens or underscores and be unique ignoring case. The compiler supports at most 16,384 requested codepoints and an 8192×8192 atlas; choose the character coverage your interface needs.</p>
<p>The <a href="/font-atlas.schema.json">JSON schema</a> is also exported as <code>ludic-canvas/font-atlas.schema.json</code> for editors. <code>--help</code> and <code>--version</code> need no compilation. Node currently emits its standard WASI experimental-feature warning during generation; a successful command still exits with status 0.</p>`,
  ],
  [
    'integration',
    'Game-loop integration',
    `<p>Place the game world and UI in the same positioned parent. The game owns the world canvas; Ludic Canvas draws a transparent overlay.</p>${code(
      `<div style="position:relative;width:100%;height:480px">
  <canvas id="world" aria-hidden="true"
    style="display:block;width:100%;height:100%"></canvas>
  <canvas id="ui" aria-label="Game interface"
    style="position:absolute;inset:0;width:100%;height:100%"></canvas>
</div>`,
      'html',
      'index.html',
    )}<p>The loop below assumes your application provides <code>game</code> and <code>Hud</code>. Adapt it to your engine, or explore the <a href="/play/">complete courier example</a>.</p>${code(
      `const overlayCanvas = document.querySelector<HTMLCanvasElement>('#ui')!;
const ui = await createUI({ canvas: overlayCanvas, autoStart: false });
ui.render(<Hud snapshot={game.snapshot()} onPause={() => game.pause()} />);

function tick(now: number) {
  game.update(now);
  game.draw();
  ui.frame(now);
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);`,
      'tsx',
      'Game-loop recipe',
    )}<p>A page or editor that is still most of the time can leave an unchanged root alone. With <code>autoStart: false</code>, <code>ui.frames</code> reports when the next frame would differ from the last one: after a React commit, input, a resize, a loaded image or font, and while something moves.</p>${code(
      `let queued = 0;
const stop = ui.frames?.subscribe(() => {
  queued ||= requestAnimationFrame((now) => {
    queued = 0;
    ui.frame(now);
  });
});`,
      'tsx',
      'Draw on demand',
    )}<p>The root cannot see new values written into a <code>RectBatch</code> buffer, or a canvas that the page moves without resizing. Call <code>ui.frames?.request()</code> after those. <code>ui.frames</code> is available on browser roots only.</p><p>For a large HUD, set <code>maxBackingDimension: 2048</code> in <code>createUI</code> to limit the longer backing edge to 2048 pixels. The root first applies <code>maxDpr</code> (default 2), then scales both axes together to fit the requested cap and device limits. A 3200 × 800 CSS canvas becomes a 2048 × 512 buffer on a device that supports it. Layout and pointer coordinates stay in CSS pixels. Read <code>ui.deviceScale</code> for the next frame’s scale without resizing the canvas. The cap is optional, requires a positive integer and does not resize engine-owned buffers (<code>manageCanvasSize: false</code>).</p>
    <p>A transparent overlay canvas is the simplest integration with any browser rendering engine: give the world and UI separate canvases in the same positioned container. With default scroll settings use <code>renderer: 'auto'</code> to try WebGL 2 before WebGL 1, or request <code>'webgl2'</code> or <code>'webgl1'</code> to require that version. Omit this option to keep WebGL 1 or use the version of a supplied context. The batcher uses core vertex arrays on WebGL 2 and detects <code>OES_vertex_array_object</code> on WebGL 1. Without it, the batcher rebinds attributes and resets instancing divisors when available. For shared rendering, pass a WebGL 1 or 2 <code>context</code> and call <code>frame()</code> after the game pass. Canvas dimensions remain engine-owned by default when a context is supplied.</p><p>The UI binds the default framebuffer and changes viewport, buffers, shaders, texture bindings, vertex attributes, blending and depth/cull/scissor state. It does not snapshot or restore the engine's GL state. Reset or invalidate your engine's state cache before its next draw. End transform feedback before the UI pass. The UI draws to the default framebuffer only. Use an overlay with non-WebGL renderers.</p><p>New React renders commit asynchronously. Re-render after game state changes; do not re-render solely to advance animations. Call <code>stop()</code> to pause automatic frames and <code>destroy()</code> when leaving a scene. Destroying is idempotent and allows the same canvas to be mounted again.</p>`,
  ],
  [
    'motion',
    'Sampling motion',
    `<p>Use the optional <code>ludic-canvas/motion</code> entry point to sample values from your own clock. No renderer or animation loop is created. Durations and elapsed times are in milliseconds.</p>${code(
      `import { sample, timing, spring } from 'ludic-canvas/motion';

const midway = sample(timing(200, 'linear'), 0, 100, 100);
// Change the target without discarding the current velocity.
const next = sample(spring(), midway.value, 150, 16, midway.velocity);`,
      'typescript',
      'Retarget a moving value',
    )}<p>Use the returned <code>value</code> in the next frame. Stop sampling when <code>settled</code> is true. For sequences and parallel tracks, resolve the description with <code>resolveTimeline</code> and pass the result to <code>sampleTimeline</code>.</p>
<h3>Continue a two-axis pan</h3>
<p>Use <code>PanGlide</code> for an unbounded surface, not a scroll region with native inertia. Keep one mutable position object per surface. Use logical points for coordinates and deltas, and monotonic milliseconds from the same clock for all events and frames.</p>${code(
      `import { PanGlide } from 'ludic-canvas/motion';

const pan = new PanGlide();
const position = { x: 0, y: 0 };

function down(now: number) {
  pan.start(now);
}
function drag(dx: number, dy: number, now: number) {
  position.x += dx;
  position.y += dy;
  pan.track(dx, dy, now);
}
function up(now: number, reducedMotion: boolean) {
  return pan.release(position, now, reducedMotion);
}
function frame(now: number, reducedMotion: boolean) {
  const moving = pan.tick(position, now, reducedMotion);
  // Draw at position even on the final frame.
  return moving;
}`,
      'typescript',
      'Gesture callbacks for an application-owned loop',
    )}
<p><code>release</code> and <code>tick</code> return whether another frame is needed. Pass the same position object to both. Replacing it, calling <code>stop()</code> on pointer cancellation or starting another gesture stops the old glide. Reduced motion defaults to false; pass your current preference at release and on each frame to stop without jumping.</p>
<p>The tracker uses an 8 ms minimum sample interval, caps each axis at 3 points/ms and gives the new velocity 70% weight. It skips releases slower than 0.08 points/ms or more than 75 ms after the last sample. Remaining distance falls by a factor of <em>e</em> every 80 ms; each axis settles within half a point of its target.</p>`,
  ],
  [
    'webgpu',
    'WebGPU rendering',
    `${code(
      `const ui = await createUI({
  canvas,
  renderer: 'webgpu',
  scrollMode: 'canvas',
  onContextLost: () => showRestartPrompt(),
});`,
      'tsx',
      'Dedicated WebGPU canvas',
    )}<p>Use a secure context with an available WebGPU adapter. The root requests a dedicated device, loads its shader on demand and uses the preferred canvas format. Each instance carries a single primitive; changes of clip and image share a vertex upload within a batch. Adapters with <code>shader-f16</code> interpolate colors at half precision. Positions and distance fields remain full precision.</p><p>This opt-in renderer uses canvas scrolling, not native scroll tiles. Do not provide a shared WebGL context or force native scrolling. To choose at runtime, pair <code>renderer: 'auto'</code> with <code>scrollMode: 'canvas'</code> on a dedicated surface. The renderer attempts WebGPU first, then WebGL 2 and WebGL 1 if the adapter is unavailable, blocked by policy, or no WebGPU context is available. Device allocation and pipeline errors propagate. Inspect <code>ui.rendererInfo</code> for the backend, detected features and skipped candidates. Shared WebGL contexts and native scrolling never request a device. If initialization fails, use a fresh canvas to retry with WebGL: a canvas cannot switch context type. Device loss suspends drawing and input. Destroy and recreate the root; automatic context restoration is WebGL-only.</p>`,
  ],
  [
    'compositor-worker',
    'Drawing in a worker',
    `<p>Experimental. Springs on layers, touch coasts and smooth scroll steps can keep moving while your code keeps the page busy.</p>${code(
      `const ui = await createUI({ canvas, compositor: true });
console.log(ui.rendererInfo);`,
      'tsx',
      'Opting in to the worker',
    )}<p>React, layout, text, input and accessibility stay on the page, so new input still waits for it. Motion that is already running does not. The worker needs WebGL 2 on an <code>OffscreenCanvas</code> and a graphics card. Otherwise today's renderer draws, and <code>rendererInfo.skipped</code> gives a reason such as <code>compositor:no-graphics-card</code>. If a worker fails, a new one takes over on a new canvas. After two failures the page draws.</p><p>The option uses canvas scrolling and cannot share your WebGL <code>context</code>. Regions and layers with a text field in them move on the page, as before. With a content security policy, allow your own origin in <code>worker-src</code>, <code>script-src</code> and <code>connect-src</code>, and allow <code>'wasm-unsafe-eval'</code>.</p>`,
  ],
  [
    'component-timelines',
    'Coordinating component motion',
    `<p>Give mounted primitives refs and bind their entrance and exit to one root clock. The root samples the timeline when it draws each frame, so the motion also moves the hit targets. No React render is needed for each sample.</p>${code(
      `import { useRef } from 'react';
import { View, useTimeline, sequence, animate, label, type NodeHandle } from 'ludic-canvas';

function Reveal({ open }: { open: boolean }) {
  const panel = useRef<NodeHandle>(null);
  const detail = useRef<NodeHandle>(null);
  const motion = { type: 'timing', duration: 180 } as const;
  useTimeline(() => sequence([
    animate(panel, { opacity: [0, 1], translateY: [12, 0] }, motion),
    label('detail'),
    animate(detail, { opacity: [0, 1] }, motion, { at: -60 }),
  ]), [], { active: open });
  return <View ref={panel} style={{ width: 180, height: 90, background: '#14243a' }}>
    <View ref={detail} style={{ width: 100, height: 4, background: '#78d6c2' }} />
  </View>;
}`,
      'tsx',
      'Reverse from the current position',
    )}<p>Use <code>parallel</code> to start together, <code>stagger</code> to space starts, or <code>step</code> to group targets with individual specs. Animate opacity, translation, uniform scale and solid background color. Timelines snapshot the root’s duration, curve, spring, animation scale and motion preference at creation. Scale applies to timings, delays, offsets and stagger intervals; zero skips animation. Reduced motion skips movement unless explicitly kept. Later preference changes do not retime an existing timeline. The hook rebuilds on dependency changes; include each target’s identity if it can be replaced.</p><p>Leave out <code>active</code> for manual playback or call <code>createTimeline</code> on already mounted refs. The handle starts paused. Use <code>seek</code> with milliseconds or a label, <code>speed</code> with a positive factor, and <code>play</code>, <code>pause</code> or <code>reverse</code>. Its <code>finished</code> promise resolves true at an endpoint, false on cancellation. Removing a target cancels the entire timeline. Until cancelled, a finished timeline holds its values. All targets must share a root.</p>`,
  ],
  [
    'motion-compositor',
    'Composing a motion scene',
    `<p>Use a separate, uninitialized canvas for a retained animation. Pass <code>{ container }</code> instead of a canvas to let the library create and remove a canvas and transfer it to a module worker when supported. The worker samples the timeline and draws its layers with OffscreenCanvas 2D, without a per-frame trip through React or the main thread. If workers are blocked or unsupported at startup the same renderer runs locally. Check <code>threaded</code> after initialization. This is separate from the UI root: it does not move Yoga, React, input or the UI renderer to the worker.</p>${code(
      `import { createMotionCompositor } from 'ludic-canvas';

const player = createMotionCompositor(canvas, {
  width: 320, height: 180, loop: true,
  layers: [{ id: 1, x: 160, y: 90, width: 108, height: 4,
             cornerRadius: 2, background: '#77e0ca' }],
  timeline: {
    type: 'step',
    tracks: [{
      layer: 1, property: 'rotation', from: 0, to: 2 * Math.PI,
      spec: { type: 'timing', duration: 3500, curve: 'linear' },
    }],
  },
});
player.resize(320, 180, devicePixelRatio);
// At unmount: player.destroy();`,
      'typescript',
      'One rotating stroke',
    )}<p>Layers have unique IDs and center coordinates. Use numeric channels for translation, scale, opacity, corner radius and rotation in radians; normalized anchors default to the center. Individual transform tracks override the corresponding fields of a combined transform track. Animated backgrounds use premultiplied RGBA tuples. Scenes are snapshotted once. Use <code>pause()</code>, <code>seek(ms)</code> and <code>play()</code> for playback. Reduced motion at creation suppresses playback, but not explicit seeks. Set CSS dimensions separately and call <code>resize</code> on size or pixel-ratio changes. Always call <code>destroy</code> on teardown. A supplied canvas stays local unless you provide <code>recoverCanvas(previous, error)</code>. This callback must return a fresh canvas and handle any DOM replacement. A transferred canvas cannot be reused. On worker failure a library-owned canvas is replaced automatically. Local recovery restores the last requested size, seek and play state, not the exact frame displayed by the worker.</p>`,
  ],
  [
    'presence',
    'Entering and leaving',
    `<p>Spread a transition on the element you conditionally render. Keep its parent mounted. On removal, the siblings reflow immediately. The departing subtree still paints but no longer receives input, focus or accessibility actions.</p><p>React still runs cleanup on removal. Keep resources needed by the exit in a surviving parent. For example, call <code>useLiveImage</code> in that parent and pass its <code>src</code> to the departing Image. A hook inside the departing subtree releases its texture before the exit can draw it.</p><p>Put <code>exit</code> on the subtree while it is visible. This lets the painter save the last painted rectangle columns, palette, text rows and line endpoints before a producer reuses them. A packed batch under an exit therefore costs extra storage proportional to the rows in the batch. If you add the exit and remove the branch in the same commit cycle, keep the buffers unchanged through removal.</p><p>A returning element gets fresh controls and scroll ownership. Its animated properties resume, but Yoga places it in the current layout. With the exit armed, a rejected frame leaves the last accepted paint order and content. These saved visuals do not restore React state, callbacks or controls. An earlier child exit travels with its parent if the parent also leaves.</p>${code(
      `import { View, combine, fade, slide } from 'ludic-canvas';

const reveal = combine(
  fade({ duration: 180, reducedMotion: 'crossfade' }),
  slide('bottom', { distance: 16 }),
);

function Notice({ open }: { open: boolean }) {
  return open ? <View key="notice" {...reveal}
    style={{ width: 160, height: 40, background: '#77e0ca' }} /> : null;
}`,
      'tsx',
      'Slide and fade a notice',
    )}<p>With the same key, component type and parent, returning before removal finishes resumes from the last painted pose. A different key starts independently.</p><p>Use <code>move={{ type: 'spring', response: 300, dampingFraction: 0.8 }}</code> on a keyed row to animate a change in its position within the parent. Layout updates immediately. The row and its hit area travel together, and a new target preserves the spring’s velocity. Scrolling and viewport resizes do not start a move. Removing <code>move</code> leaves an active move running, even during the row’s own exit. If the parent exits instead, its children freeze in place within it. Reduced motion skips moves unless the spec sets <code>reducedMotion: 'keep'</code>.</p><p>Use <code>asymmetric({ enter, exit })</code> for different poses. A slide defaults to the measured width or height. Later parts of <code>combine</code> override earlier fields, including timing.</p><p>Specify milliseconds, <code>duration: 'platform'</code> or an <code>animation</code> spec. Use a finite exit: paused and endless tracks do not extend the lifetime. Reduced motion defaults to a stationary fade for these helpers, at platform duration for spatial effects. Legacy entry-only offsets still appear instantly. Use <code>instant</code> to skip a transition or <code>keep</code> to preserve it.</p>`,
  ],
  ['text-entry', 'Native text entry', editingGuide(code, version)],
  [
    'input',
    'Input & accessibility',
    `<p>Use <code>onPress</code>, <code>onHover</code>, <code>hoverStyle</code>, <code>pressStyle</code>, <code>disabled</code> and <code>hotkey</code> on primitives. Hover, press and focus blend on the frame clock. The platform animation scale adjusts their duration; zero scale or reduced motion applies the new state immediately. Solid background and border colors blend over the transitioning base, with press taking precedence over hover. Give every pressable a meaningful <code>label</code>; descendant text supplies a fallback. Pointer input, vertical wheel scrolling and touch drags are supported. Canvas hotkeys activate only while that canvas or one of its mirrored controls has focus, so roots do not steal each other's keys.</p><p>Use <code>&lt;View role="heading" level={2}&gt;</code> for a heading (levels 1–6) or <code>&lt;View role="link" href="/guide/"&gt;</code> for a link. Supply a label or child Text. Links accept relative URLs, HTTP and HTTPS. A primary click or Enter calls <code>onPress</code> once; call <code>event?.preventDefault()</code> there to cancel navigation. Space does not activate links. Modified clicks, middle clicks and context menus belong to the browser. Native hosts receive the destination and level; applications handle native navigation.</p><p>Each ordinary painted pressable is mirrored by an invisible DOM button in paint order. Tab moves between buttons and Enter/Space activates them; focus is drawn in the canvas. Canvas focus itself enables scoped hotkeys. Set <code>announce</code> on Text to publish its changed content to a polite live region.</p><p>This is a limited control mirror, not complete accessibility semantics. It does not expose all static canvas text as a document. Native text fields are described in <a href="#text-entry">Native text entry</a>. Modal focus scopes and controller action methods are described in <a href="#controls">Controls, modals &amp; controllers</a>. Validate the complete interface with keyboard users and assistive technology. Provide a separate DOM interface where richer semantics are needed.</p><p>Browser roots follow live changes to <code>prefers-reduced-motion</code>. Portable hosts can supply the current preset and updates through <code>subscribeMotion</code>. A true reduction flag from either the host or application wins unless you explicitly override it with the <code>reducedMotion</code> root option or setter. <code>setReducedMotion(true)</code> disables enter transitions, tweens (except explicit <code>reducedMotion: 'keep'</code> overrides), hover interpolation, glow pulses, breathing and marching-line motion. <code>setTextScale()</code> changes both text measurement and drawing.</p><p>Pass a <code>motion</code> preset at creation or replace it with <code>ui.setMotion({ ...defaultPlatformMotion, animationScale: 2 })</code>. This doubles new transition durations on this root only. Positive scale changes do not retime active property transitions. Zero scale from either side disables motion on the next frame, even with an explicit override. Timing curve and spring fields describe the platform preset; numeric transitions keep their own easing. Manual frame loops must still call <code>frame()</code>.</p>`,
  ],
  ['controls', 'Controls, modals & controllers', controlRecipes(code)],
  ['world-input', 'Wheel & world input', inputGuide(code, version)],
  ['virtualization', 'Large collections & performance', virtualizationGuide(code)],
  ['scrolling', 'Browser-native scrolling', scrollingGuide(code)],
  ['production', 'Production support & limits', productionGuide(code)],
  ['troubleshooting', 'Troubleshooting', troubleshooting],
  [
    'build',
    'Build, verify & contribute',
    `${code(
      `git clone https://github.com/VictorQueiroz/ludic-canvas.git
cd ludic-canvas
npm ci
npm run dev
npm run check

# Optional: rebuild Yoga with raw Clang/LLVM (no Emscripten)
npm run toolchain -- --llvm /path/to/llvm
npm run wasm
npm run fontgen:wasm

# Build the distributable package
npm pack`,
      'bash',
      'Terminal',
    )}<p>Node 24 or newer is required for repository tooling. The native build needs CMake 3.28+, LLVM with wasm32 and wasm-ld. The bootstrap downloads SHA-256-pinned WASI sysroot and compiler-rt inputs. Yoga sources are pinned by version and hash. The committed layout module lets consumers and Vercel build without the native toolchain.</p><p>The public repository uses a fresh history and contains the library, generic examples, font notices and reproducible build sources. The API reference is generated from emitted TypeScript declarations during every documentation build. Run <code>npm run check</code> before a release. The Vercel project builds <code>npm run docs:build</code> and serves <code>site/</code> from the repository root.</p><p>Compatibility: React 19.3.1 is the tested peer version; react-reconciler 0.34.0 is pinned. Browser requirements include WebAssembly SIMD/bulk-memory, WebGL 1 or 2, createImageBitmap and Pointer Events. CI exercises Chromium, Firefox and WebKit with desktop and mobile-emulated viewports. Physical device certification remains application-owned; see <a href="#production">Production support &amp; limits</a>.</p>`,
  ],
];
const guide =
  `<p class="eyebrow">DOCUMENTATION / VERSION ${version}</p><h1>Build the interface.<br>Keep your engine.</h1><p class="lead">A practical guide from the first component to a game-driven rendering loop.</p><div class="learning-path" aria-label="Choose a starting point"><a href="#project-init"><span>01 / START HERE</span><strong>Generate your project</strong><small>A Canvas2D or Three.js world, fonts and controlled HUD.</small></a><a href="#start"><span>02 / EXISTING PROJECT</span><strong>Mount your first UI</strong><small>A complete manual setup and working counter.</small></a><a href="/components/"><span>03 / COMPOSE CONTROLS</span><strong>Make it your own</strong><small>One set of behaviors, two visual identities.</small></a><a href="/play/"><span>04 / PLAY THE EXAMPLES</span><strong>See complete integrations</strong><small>2D and 3D games with their own custom interfaces.</small></a></div>` +
  guideSections.map(([id, title, body]) => `<section id="${id}"><h2>${title}</h2>${body}</section>`).join('');
const publicNames = new Set();
for (const match of readFileSync('dist/index.d.ts', 'utf8').matchAll(/\{([^}]+)\}/g))
  for (const name of match[1].split(',')) if (name.trim()) publicNames.add(name.trim().replace(/^type\s+/, ''));
// UIRoot inherits methods whose types are exported only from the portable entry point.
const coreRootNames = new Set();
const core = readFileSync('dist/core.d.ts', 'utf8');
for (const match of core.matchAll(/export type \{([^}]+)\} from ['"]\.\/platform\/root-types\.ts['"]/g)) {
  for (const name of match[1].split(',').map((value) => value.trim())) {
    if (name && !publicNames.has(name)) {
      coreRootNames.add(name);
      publicNames.add(name);
    }
  }
}
const entries = [];
for (const file of [
  'root',
  'platform/root-types',
  'platform/tooltip',
  'platform/contracts',
  'context',
  'live-image',
  'stroke-mask',
  'browser/system-text-mask',
  'timeline',
  'browser/motion-compositor',
  'controls',
  'navigation-split',
  'primitives',
  'assets',
  'defaults',
  'runtime/types',
  'runtime/presence/transitions',
  'runtime/motion/transition-spec',
  'runtime/reconciler',
  'runtime/observer',
  'runtime/react-cache',
  'runtime/react-profile',
  'runtime/profile',
  'runtime/text-metrics',
  'scroll',
  'virtual-list',
  'virtual-flow',
  'document',
  'doc-text',
  'text-input',
  'virtual/range',
  'gfx/font',
  'resources',
]) {
  const source = readFileSync(`dist/${file}.d.ts`, 'utf8');
  const matches = [...source.matchAll(/^(?:export )?(?:declare )?(?:interface|type|const|function)\s+(\w+)/gm)];
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index],
      next = matches[index + 1];
    if (!publicNames.has(match[1])) continue;
    let end = next?.index ?? source.length;
    const nextDoc = source.lastIndexOf('/**', end);
    if (nextDoc > match.index && /^\/\*\*[\s\S]*?\*\/\s*$/.test(source.slice(nextDoc, end))) end = nextDoc;
    let start = match.index;
    const previousDoc = source.lastIndexOf('/**', start);
    if (previousDoc >= 0 && /^\/\*\*[\s\S]*?\*\/\s*$/.test(source.slice(previousDoc, start))) start = previousDoc;
    let declaration = source
      .slice(start, end)
      .trim()
      .replace(/export \{\};\s*$/, '')
      .replace(/^export type \{[^}]*\} from [^;]+;\s*$/gm, '')
      .trim();
    if (match[1] === 'AtlasJson')
      declaration = 'interface Bounds { left: number; top: number; right: number; bottom: number; }\n\n' + declaration;
    entries.push({ name: match[1], declaration });
  }
}
for (const name of publicNames)
  if (!entries.some((entry) => entry.name === name)) throw new Error(`Undocumented public export: ${name}`);
const api = `<p class="eyebrow">REFERENCE / GENERATED FROM TYPESCRIPT</p><h1>The public API.</h1><p class="lead">Exact signatures, types and property documentation for version ${version}.</p><p>Generated from package declarations. Optional properties use <code>?</code>. Dimensions use CSS pixels unless stated otherwise. Import these symbols from <code>ludic-canvas</code> unless otherwise noted. ReactNode and ComponentType refer to the standard React types. FontName is a string identifying one of your registered faces. Internal renderer, layout and GPU classes are intentionally private.</p>${entries.map(({ name, declaration }) => `\n<section id="${name}" class="api-entry">\n<h2>${name}<a class="anchor" href="#${name}" aria-label="Link to ${name}">#</a></h2>\n${coreRootNames.has(name) ? '<p>Import from <code>ludic-canvas/core</code>.</p>' : ''}${apiCode(declaration, name)}\n</section>`).join('')}`;
const play =
  '<div class="game-heading"><div><p class="eyebrow"><span class="status-dot"></span> PLAYABLE INTEGRATION EXAMPLE</p><h1>Orbital Relay</h1><p>Collect three cargo pods, cross the debris belt, and deliver them to Relay. Select a beacon to fly there. Boost to cross faster. Dock to repair.</p></div><a class="text-link" href="https://github.com/VictorQueiroz/ludic-canvas/tree/main/examples/orbital-relay">Explore the source ↗</a></div><section class="game-frame" aria-label="Orbital Relay mini game"><div class="game-toolbar"><div><span class="status-dot"></span><span>LIVE GAME / LUDIC CANVAS UI</span></div><div><label><input id="game-motion" type="checkbox"> Reduce motion</label><button id="game-size" type="button" aria-pressed="false">Compact layout</button></div></div><div id="game-stage" data-island><canvas id="game-world" aria-hidden="true"></canvas><canvas id="game-ui" aria-label="Orbital Relay game interface. Select Launch courier to begin. Use Tab and Enter for controls, 1 to 4 for destinations, B to boost, and Escape to pause."></canvas><p id="game-loading" role="status">Loading game and two MSDF font atlases...</p></div><div class="game-toolbar"><span>YOUR WORLD + YOUR REACT COMPONENTS</span><span id="game-stats">Initializing renderer</span></div></section><section class="game-notes" aria-label="How the integration works"><article><h2>One game loop. Two canvases.</h2><p>The application owns flight, cargo, collisions, and the Canvas 2D world. A transparent Ludic Canvas overlay owns the React HUD. The loop advances the simulation, draws the world, then calls <code>ui.frame(now)</code>. React reads snapshots at 10 Hz; the ship keeps moving at the display refresh rate.</p></article><article><h2>Two fonts. Separate modules.</h2><p>The interface module defines Oxanium for headings and controls. The mission module defines Space Mono for telemetry and cargo. Each has its own font configuration and generated atlas. The root combines their <code>FontSource</code> exports. Run <code>npm run fonts:game</code> to regenerate both with the bundled CLI.</p></article><article><h2>Resize the mission.</h2><p>Try Compact layout or resize your window. Nested flex rows, progress bars and tabbed cargo panels become a narrow HUD with an on-demand manifest. <code>ResizeObserver</code> gives the game camera and UI the same dimensions. Pause menus block background controls, and Tab/Enter use the library\'s accessibility mirror.</p></article></section>';
for (const [path, html] of [
  ['docs/components/index.html', layout('Components', 'components', componentsPage(code, version))],
  ['docs/play/index.html', layout('Play', 'play', playPage(code))],
  ['docs/play/orbital-relay/index.html', layout('Orbital Relay', 'orbital', play)],
  ['docs/3d/index.html', layout('Kestrel Survey', '3d', surveyPage(code))],
  ['docs/performance/index.html', layout('Performance', 'performance', performancePage())],
  ['docs/native-scroll/index.html', layout('Native scrolling experiment', 'nativeScroll', nativeScrollPage())],
  ['docs/index.html', layout('React interfaces for browser games', 'home', home)],
  ['docs/input/index.html', layout('Map and sidebar input', 'input', inputPage())],
  ['docs/selection/index.html', layout('Text selection', 'selection', selectionPage())],
  [
    'docs/guide/index.html',
    layout(
      'Guide',
      'guide',
      guide,
      '<span class="aside-title">IN THIS GUIDE</span>' +
        guideSections.map(([id, title]) => `<a href="#${id}">${title}</a>`).join(''),
    ),
  ],
  [
    'docs/api/index.html',
    layout(
      'API reference',
      'api',
      api,
      '<span class="aside-title">PUBLIC EXPORTS</span>' +
        entries.map(({ name }) => `\n<a href="#${name}">${name}</a>`).join('') +
        '\n',
    ),
  ],
]) {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(path, html + '\n');
}
writeFileSync(
  'docs/public/robots.txt',
  'User-agent: *\nAllow: /\nSitemap: https://libraries.ludic-canvas.victorqueiroz.dev/sitemap.xml\n',
);
writeFileSync(
  'docs/public/sitemap.xml',
  '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    ['', 'guide/', 'components/', 'api/', 'performance/', 'play/', 'play/orbital-relay/', '3d/', 'input/']
      .map((path) => `<url><loc>https://libraries.ludic-canvas.victorqueiroz.dev/${path}</loc></url>`)
      .join('') +
    '</urlset>\n',
);
writeFileSync(
  'docs/public/llms.txt',
  `# Ludic Canvas\n\nReact UI for browser games, using Yoga WASM and WebGL 1, WebGL 2 or WebGPU.\n\n- [Guide](https://libraries.ludic-canvas.victorqueiroz.dev/guide/)\n- [Components](https://libraries.ludic-canvas.victorqueiroz.dev/components/)\n- [API](https://libraries.ludic-canvas.victorqueiroz.dev/api/)\n- [Performance](https://libraries.ludic-canvas.victorqueiroz.dev/performance/)\n- [Playable example](https://libraries.ludic-canvas.victorqueiroz.dev/play/)\n- [Source](https://github.com/VictorQueiroz/ludic-canvas)\n`,
);
dispose();
console.log(`Generated documentation for ${entries.length} public exports`);
