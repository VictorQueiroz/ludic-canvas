import { studyControls } from '../support/study.ts';
import { control, test, expect } from '../controls.ts';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, relative } from 'node:path';
import type { Page } from '@playwright/test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';
import { present } from '../../src/present.ts';

const root = resolve(import.meta.dirname, '../..');
const npmCli = process.env.npm_execpath;
let staging: string;
let artifact: string;
let identity: Record<string, unknown>;
const npm = (args: string[], cwd: string) =>
  execFileSync(process.execPath, [present(npmCli, 'npm_execpath'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** Follows string keys through parsed JSON; a missing step throws rather than reading as undefined. */
const field = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((parent, key) => {
    if (typeof parent !== 'object' || parent === null || !Object.hasOwn(parent, key))
      throw new Error(`Missing JSON field ${path.join('.')}`);
    return Reflect.get(parent, key);
  }, value);
const text = (value: unknown, ...path: string[]) => {
  const found = field(value, ...path);
  if (typeof found !== 'string') throw new Error(`JSON field ${path.join('.')} is not a string`);
  return found;
};
const readJSON = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'));
/** Points the copied consumer at the artifact under test. */
async function useArtifact(project: string, indent?: number) {
  const path = join(project, 'package.json');
  const manifest = await readJSON(path);
  const dependencies = field(manifest, 'dependencies');
  if (typeof dependencies !== 'object' || dependencies === null) throw new Error('Consumer has no dependencies');
  Object.assign(dependencies, { 'ludic-canvas': artifact });
  await writeFile(path, JSON.stringify(manifest, null, indent) + (indent ? '\n' : ''));
}

test.beforeAll(async () => {
  if (!npmCli) throw new Error('Run through npm run test:consumer');
  staging = await mkdtemp(join(tmpdir(), 'ludic-browser-consumer-'));
  // Registry runs retain npm's integrity-locked artifact; source runs install
  // the actual release tarball, never a workspace alias or symlink.
  artifact = process.env.LUDIC_CONSUMER_PACKAGE ?? '';
  if (artifact === 'registry') {
    artifact = text(
      await readJSON(join(root, 'examples/first-interface/package.json')),
      'dependencies',
      'ludic-canvas',
    );
  }
  if (!artifact) {
    const packed: unknown = JSON.parse(npm(['pack', '--json', '--pack-destination', staging], root));
    artifact = join(staging, text(packed, '0', 'filename'));
    identity = {
      kind: 'packed',
      version: text(packed, '0', 'version'),
      integrity: `sha512-${createHash('sha512')
        .update(await readFile(artifact))
        .digest('base64')}`,
    };
  } else {
    if (!/^\d+\.\d+\.\d+$/.test(artifact)) throw new Error('Registry consumer requires an exact version');
    const response = await fetch(`https://registry.npmjs.org/ludic-canvas/${artifact}`, {
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) throw new Error(`Registry metadata HTTP ${response.status}`);
    const metadata: unknown = await response.json();
    identity = {
      kind: 'registry',
      version: text(metadata, 'version'),
      integrity: text(metadata, 'dist', 'integrity'),
      gitHead: typeof metadata === 'object' && metadata && 'gitHead' in metadata ? metadata.gitHead : undefined,
    };
  }
  identity.checkout = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
});

test.afterAll(async () => {
  if (staging) await rm(staging, { recursive: true, force: true });
});

async function port() {
  const socket = createServer();
  await new Promise<void>((done) => socket.listen(0, '127.0.0.1', done));
  const address = socket.address();
  if (!address || typeof address === 'string') throw new Error('No available consumer port');
  await new Promise<void>((done, reject) => socket.close((error) => (error ? reject(error) : done())));
  return address.port;
}

async function serve(project: string, script: 'dev' | 'preview', action: (url: string) => Promise<void>) {
  const assigned = await port();
  const child = spawn(
    process.execPath,
    [
      present(npmCli, 'npm_execpath'),
      'run',
      script,
      '--',
      '--host',
      '127.0.0.1',
      '--port',
      String(assigned),
      '--strictPort',
    ],
    { cwd: project, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => (log += chunk));
  child.stderr.on('data', (chunk) => (log += chunk));
  const url = `http://127.0.0.1:${assigned}/`;
  try {
    await expect
      .poll(
        async () => {
          if (child.exitCode !== null) throw new Error(`${script} exited before startup:\n${log}`);
          return fetch(url, { signal: AbortSignal.timeout(1000) }).then(
            (response) => response.ok,
            () => false,
          );
        },
        { timeout: 60000, message: `${script} must start through its normal npm lifecycle` },
      )
      .toBe(true);
    await action(url);
  } finally {
    if (child.pid) {
      if (process.platform === 'win32') {
        try {
          execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } catch {}
      } else {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {}
      }
      if (child.exitCode === null) await new Promise<void>((done) => child.once('exit', () => done()));
    }
    await test.info().attach(`${script}-server.log`, { body: log, contentType: 'text/plain' });
  }
}

/**
 * Versions up to 0.18 put an element behind each control, and do not answer `ludic-controls`. The published version
 * can be one of those, so answer for it. This adds nothing for later versions, which have no such elements.
 */
const answerForElements = () =>
  document.addEventListener(
    'ludic-controls',
    (event) => {
      const canvas = event.target;
      if (!(event instanceof CustomEvent) || !Array.isArray(event.detail) || !(canvas instanceof HTMLCanvasElement))
        return;
      // A world's own canvas can lie beside the interface's. One of them is enough.
      if (canvas !== canvas.parentElement?.querySelector('canvas')) return;
      const from = canvas.getBoundingClientRect();
      const answers: unknown[] = event.detail;
      for (const button of canvas.parentElement.querySelectorAll('button') ?? []) {
        const { x, y, width, height } = button.getBoundingClientRect();
        const { disabled } = button;
        const label = button.ariaLabel ?? button.textContent;
        const focused = document.activeElement === button;
        const focus = () => button.focus();
        const box = { x: x - from.x, y: y - from.y, width, height };
        answers.push({ role: 'button', label, ...box, focused, disabled, hidden: false, focus });
      }
    },
    { capture: true },
  );

async function check(page: Page, url: string, kind: string) {
  const errors: string[] = [];
  const consoleMessages: { type: string; text: string }[] = [];
  const assets: { url: string; status: number; type: string; magic: number[] }[] = [];
  const pending: Promise<void>[] = [];
  const onError = (error: Error) => errors.push(error.message);
  const onConsole = (message: import('@playwright/test').ConsoleMessage) => {
    if (['warning', 'error'].includes(message.type()))
      consoleMessages.push({ type: message.type(), text: message.text() });
  };
  const onResponse = (response: import('@playwright/test').Response) => {
    // Vite also serves JS URL-export wrappers at *.png?import. Only inspect
    // bytes fetched by the renderer, not modules that name those assets.
    if (response.request().resourceType() === 'script') return;
    if (!/\.(wasm|png)(?:\?|$)/.test(response.url())) return;
    pending.push(
      response
        .body()
        .then((bytes) => {
          assets.push({
            url: response.url(),
            status: response.status(),
            type: response.headers()['content-type'] ?? '',
            magic: [...bytes.subarray(0, 4)],
          });
        })
        .catch((error: unknown) => {
          errors.push(`Asset body ${response.url()}: ${error instanceof Error ? error.message : String(error)}`);
        }),
    );
  };
  page.on('pageerror', onError);
  page.on('console', onConsole);
  page.on('response', onResponse);
  try {
    await page.goto(url);
    if (kind === 'first-interface') {
      const add = control(page, 'button', { name: /^Add one \(count \d+\)$/ });
      await expect(add).toBeAttached();
      await expect(add).toHaveInfo({ label: 'Add one (count 0)' });
      // Click the actual canvas coordinates so this exercises the renderer's hit testing.
      const box = await add.boundingBox();
      if (!box || !box.width || !box.height) throw new Error('Counter has no painted hit target');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(add).toHaveInfo({ label: 'Add one (count 1)' });
      await add.press('Enter');
      await expect(add).toHaveInfo({ label: 'Add one (count 2)' });
      await expect(add).toBeFocused();
      await expect(page.locator('#status')).toBeHidden();
      if (identity.kind === 'packed' && page.context().browser()?.browserType().name() === 'chromium') {
        for (const owned of [false, true]) {
          const [worker] = await Promise.all([
            page.waitForEvent('worker'),
            page.evaluate((owned) => window.dispatchEvent(new CustomEvent('start-study', { detail: owned })), owned),
          ]);
          const surface = page.locator('#packed-study canvas');
          const painted = () =>
            surface.evaluate((canvas) => {
              const ctx = document.createElement('canvas').getContext('2d');
              if (ctx === null) throw new Error('Missing 2d context');
              ctx.drawImage(canvas as HTMLCanvasElement, 0, 0, 96, 84);
              return ctx.getImageData(0, 0, 96, 84).data.some((value, i) => i % 4 === 3 && value > 0);
            });
          await expect.poll(painted).toBe(true);

          const original = present(await surface.elementHandle(), 'original element');

          await worker.evaluate(() => self.postMessage({ type: 'lost' }));
          await expect.poll(() => original.evaluate((el) => el.isConnected)).toBe(false);
          await expect(surface).toHaveCount(1);
          await expect.poll(painted).toBe(true);
          await expect.poll(() => page.workers().includes(worker)).toBe(false);
          await page.evaluate(() => window.dispatchEvent(new Event('stop-study')));
          await expect(surface).toHaveCount(0);
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        const poses = new Map<string, string>();
        for (const local of [false, true]) {
          if (local) {
            await page.reload();
            await expect(control(page, 'button', { name: 'Add one (count 0)' })).toBeAttached();
          }
          const [studyWorker] = await Promise.all([
            local ? undefined : page.waitForEvent('worker'),
            page.evaluate((local) => window.dispatchEvent(new CustomEvent('mount-study', { detail: local })), local),
          ]);
          await studyControls(page, poses, studyWorker);
        }
      }
    } else if (kind === 'kestrel-survey') {
      await expect(page.locator('#survey-stage')).toHaveAttribute('data-ready', 'true');
      await control(page, 'button', { name: 'Pause survey', exact: true }).press('Enter');
      await expect(control(page, 'button', { name: 'Close panel', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.locator('#survey-stage')).toHaveAttribute('data-phase', 'playing');
    } else {
      await expect(page.locator('#loading')).toHaveCount(0);
      await control(page, 'button', { name: 'Pause world', exact: true }).press('Enter');
      const resume = control(page, 'button', { name: 'Resume world', exact: true });
      await expect(resume).toBeAttached();
      await resume.press('Enter');
      await expect(control(page, 'button', { name: 'Pause world', exact: true })).toBeAttached();
    }
    await Promise.all(pending);
    const wasm = assets.filter((asset) => /\.wasm(?:\?|$)/.test(asset.url));
    const fonts = assets.filter((asset) => /\.png(?:\?|$)/.test(asset.url));
    expect(wasm.length, 'layout WASM must be acquired').toBeGreaterThan(0);
    expect(fonts.length, 'at least one font atlas must be acquired').toBeGreaterThan(0);
    for (const asset of wasm) {
      expect(asset.status).toBe(200);
      expect(asset.type).toContain('application/wasm');
      expect(asset.magic, 'HTML fallback must never masquerade as WASM').toEqual([0, 97, 115, 109]);
    }
    for (const asset of fonts) {
      expect(asset.status).toBe(200);
      expect(asset.magic).toEqual([137, 80, 78, 71]);
    }
    expect(errors).toEqual([]);
  } finally {
    page.off('pageerror', onError);
    page.off('console', onConsole);
    page.off('response', onResponse);
    await test.info().attach('runtime-assets.json', {
      body: JSON.stringify({ kind, url, artifact: identity, assets, errors, consoleMessages }, null, 2),
      contentType: 'application/json',
    });
  }
}

test.beforeEach(({ page }) => page.addInitScript(answerForElements));

for (const kind of ['first-interface', 'canvas2d', 'three', 'kestrel-survey']) {
  test(`${kind}: independent npm consumer starts in development and production`, async ({ page }) => {
    const project = join(staging, kind);
    if (kind === 'first-interface' || kind === 'kestrel-survey') {
      const source = join(root, 'examples', kind);
      await cp(source, project, {
        recursive: true,
        filter: (path) =>
          !relative(source, path)
            .split(/[\\/]/)
            .some((part) => ['node_modules', 'dist'].includes(part)),
      });
    } else {
      // Install only the package into a bootstrap folder, then execute its real CLI.
      const bootstrap = join(staging, `${kind}-cli`);
      npm(
        [
          'install',
          '--prefix',
          bootstrap,
          identity.kind === 'registry' ? `ludic-canvas@${artifact}` : artifact,
          '--no-audit',
          '--no-fund',
        ],
        staging,
      );
      execFileSync(process.execPath, [
        join(bootstrap, 'node_modules/ludic-canvas/cli/index.mjs'),
        'init',
        project,
        '--template',
        kind,
      ]);
    }
    await useArtifact(project, 2);
    npm(['install', '--no-audit', '--no-fund'], project);
    if (kind === 'first-interface' && identity.kind === 'packed') {
      for (const name of ['study', 'recovery'])
        await cp(join(root, 'docs', name + '.ts'), join(project, 'src', name + '.ts'));
      const { module } = await runnerImport<typeof import('../../docs/app/motion-study.tsx')>(
        join(root, 'docs/app/motion-study.tsx'),
        { configFile: false },
      );
      const figure = renderToStaticMarkup(createElement(module.MotionStudy));
      await appendFile(
        join(project, 'src', 'main.tsx'),
        `
import { mountStudy, sculpture } from './study';
import { start } from './recovery';
window.addEventListener('mount-study', (event) => {
  if (event instanceof CustomEvent && event.detail === true) Object.defineProperty(window, 'Worker', { value: undefined });
  document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(figure)});
  const study = document.querySelector<HTMLElement>('.motion-study');
  if (study === null) throw new Error('Missing study');
  study.style.cssText = 'position:fixed;inset:0;width:384px;height:336px';
  mountStudy();
},{once:true});
window.addEventListener('start-study', (event) => {
  const container = document.createElement('div');
  container.id = 'packed-study';
  container.style.cssText = 'position:fixed;inset:0;width:384px;height:336px';
  const surface = event instanceof CustomEvent && event.detail === true ? undefined : document.createElement('canvas');
  if (surface) container.append(surface);
  document.body.append(container);
  const motion = start(sculpture(), container, surface);
  window.addEventListener('stop-study', () => {
    motion.destroy();
    if (surface || container.childElementCount === 0) container.remove();
  },{once:true});
});
`,
      );
    }
    const lock = await readJSON(join(project, 'package-lock.json'));
    expect(field(lock, 'packages', 'node_modules/ludic-canvas', 'integrity')).toBe(identity.integrity);
    await serve(project, 'dev', (url) => check(page, url, kind));
    npm(['run', 'build'], project);
    await serve(project, 'preview', (url) => check(page, url, kind));
  });
}

test('optional reactor from the installed tarball mirrors one root without isolation', async ({ page }) => {
  test.skip(identity.kind !== 'packed', 'Pre-release subpath');
  const project = join(staging, 'engine-consumer');
  await cp(join(root, 'examples/first-interface'), project, {
    recursive: true,
    filter: (path) => !path.split(/[\\/]/).some((part) => part === 'node_modules' || part === 'dist'),
  });
  await useArtifact(project);
  // The guide's own opt-in code, compiled against the packed declarations.
  await cp(join(root, 'docs/mirror.ts'), join(project, 'src/mirror.ts'));
  await writeFile(
    join(project, 'src/main.tsx'),
    `
import {useLayoutEffect} from 'react';
import {createHeadlessHost,createPortableUI,RecordingRenderer,FontBook,View} from 'ludic-canvas/core';
import {prepareEngine,YogaLayout} from 'ludic-canvas/engine';
import {start} from './mirror';
import yoga from 'ludic-canvas/layout.wasm?url';

async function run(){
 const mode=location.search;
 const broken=mode==='?missing'?'/missing.wasm':mode==='?abi'?yoga:undefined;
 const runtime=broken?await prepareEngine(()=>WebAssembly.compileStreaming(fetch(broken))):await start(mode==='?on');
 const layout=await YogaLayout.load(yoga);
 const mirror=runtime.attach(layout);
 const host=createHeadlessHost({width:100,height:100});
 const ui=createPortableUI({layout,host,renderer:new RecordingRenderer(),fonts:new FontBook()});
 try{
  await new Promise<void>(ready=>{
   function Scene(){
     useLayoutEffect(()=>{ready()},[]);
     return <View label="Visible" focusable style={{width:50,height:40,background:'#123'}}/>;
   }
   ui.render(<Scene/>);
  });
  const commits=mirror.metrics.commits;
  ui.frame();
  return [runtime.mode,commits,host.semantics[0]?.label,!!runtime.reason,window.crossOriginIsolated].join(':');
 }finally{ui.destroy();mirror.dispose();}
}
run().then(value=>document.body.dataset.result=value);
`,
  );
  npm(['install', '--no-audit', '--no-fund'], project);
  npm(['run', 'build'], project);
  for (const script of ['dev', 'preview'] as const)
    await serve(project, script, async (url) => {
      const requests: string[] = [];
      const observe = (request: import('@playwright/test').Request) => {
        if (/engine[^/]*\.wasm(?:$|\?)/.test(request.url()) && !request.url().includes('?import'))
          requests.push(request.url());
      };
      page.on('request', observe);
      try {
        for (const mode of ['off', 'missing', 'abi', 'on', 'off']) {
          requests.length = 0;
          await page.goto(url + '?' + mode);
          await expect(page.locator('body')).toHaveAttribute(
            'data-result',
            mode === 'on' ? 'wasm-mirror:1:Visible:false:false' : 'typescript:0:Visible:' + (mode !== 'off') + ':false',
          );
          if (mode === 'off') expect(requests).toEqual([]);
        }
      } finally {
        page.off('request', observe);
      }
    });
});

test('packed shaping is absent from atlas builds and fetched only on demand', async ({ page }) => {
  test.skip(identity.kind !== 'packed', 'Pre-release subpath');
  const project = join(staging, 'shaping');
  await cp(join(root, 'examples/first-interface'), project, {
    recursive: true,
    filter: (path) => !path.split(/[\\/]/).some((part) => part === 'node_modules' || part === 'dist'),
  });
  await useArtifact(project);
  npm(['install', '--no-audit', '--no-fund'], project);
  const output = join(project, 'dist/assets');
  async function assets() {
    const files = await readdir(output);
    const sizes = await Promise.all(files.map(async (file) => (await stat(join(output, file))).size));
    console.log(
      'packed output',
      files.map((file, i) => [file, sizes[i]]),
    );
    return files.filter((name) => /harfbuzz|\.ttf$/i.test(name));
  }
  npm(['run', 'build'], project);
  expect(await assets()).toEqual([]);
  const traffic: string[] = [];
  page.on('request', (request) => {
    if (/harfbuzz|\.ttf/i.test(request.url())) traffic.push(request.url());
  });
  await serve(project, 'preview', async (url) => {
    await page.goto(url);
    await expect(page.locator('#status')).toHaveJSProperty('hidden', true);
    expect(traffic).toEqual([]);
  });
  npm(['install', 'harfbuzzjs@1.6.4', '--no-audit', '--no-fund'], project);
  await cp(
    join(project, 'node_modules/ludic-canvas/cli/templates/shared/fonts/Interface.ttf'),
    join(project, 'src/Interface.ttf'),
  );
  await cp(join(root, 'docs/shaping.ts'), join(project, 'src/shaping.ts'));
  await writeFile(
    join(project, 'src/main.tsx'),
    `
import {loadShaper} from './shaping';
import font from './Interface.ttf?url';
async function run(){
 if(!location.search)return 'atlas';
 const shaper=await loadShaper(font);
 if(!shaper)return 'atlas-fallback';
 const run=shaper.shape('AV',{size:20,font:'ui'},Infinity,0);
 const count=shaper.glyphs(run.id).length;
 shaper.release(run.id);
 return 'glyphs:'+count;
}
run().then(mode=>document.body.dataset.mode=mode);
`,
  );
  npm(['run', 'build'], project);
  expect((await assets()).some((file) => /harfbuzz.*wasm/.test(file))).toBe(true);
  await serve(project, 'preview', async (url) => {
    await page.goto(url);
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'atlas');
    expect(traffic).toEqual([]);
    await page.goto(url + '?shape');
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'glyphs:2');
    expect(traffic.some((path) => /harfbuzz.*wasm/.test(path))).toBe(true);
    await page.route('**/*.ttf', (route) => route.fulfill({ status: 404 }));
    await page.goto(url + '?missing');
    await expect(page.locator('body')).toHaveAttribute('data-mode', 'atlas-fallback');
  });
});
