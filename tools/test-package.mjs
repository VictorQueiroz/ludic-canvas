import { execFileSync } from 'node:child_process';
import { access, copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Run through npm run test:package');
const staging = await mkdtemp(join(tmpdir(), 'ludic-package-consumer-'));
const npm = (args, cwd) =>
  execFileSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
try {
  const packed = JSON.parse(npm(['pack', '--json', '--pack-destination', staging], root))[0];
  const paths = new Set(packed.files.map((file) => file.path));
  for (const path of [
    'cli/index.mjs',
    'cli/fonts.mjs',
    'cli/init.mjs',
    'cli/templates/shared/fonts/Interface.ttf',
    'dist/controls.js',
    'dist/browser/motion-worker.js',
    'dist/core.js',
    'dist/core.d.ts',
    'dist/native.js',
    'dist/text-input.js',
    'dist/text-input.d.ts',
    'dist/runtime/editing.js',
    'assets/fontgen.wasm',
    'assets/engine.wasm',
    'dist/engine.d.ts',
    'dist/engine.js',
    'font-atlas.schema.json',
    'licenses/FreeType-FTL.txt',
  ])
    if (!paths.has(path)) throw new Error(`Missing packed file: ${path}`);
  const project = join(staging, 'independent project');
  await mkdir(join(project, 'fonts'), { recursive: true });
  await writeFile(
    join(project, 'package.json'),
    JSON.stringify({ name: 'ludic-consumer', version: '1.0.0', private: true, type: 'module' }),
  );
  // Normal install, including npm's normal lifecycle behavior.
  npm(['install', join(staging, packed.filename), '--no-audit', '--no-fund'], project);
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { sample, timing, PanGlide, VelocityTracker } from 'ludic-canvas/motion';
       import * as core from 'ludic-canvas/core';
       import * as native from 'ludic-canvas/native';
       if (sample(timing(100, 'linear'), 0, 1, 50).value !== 0.5) throw Error('Unexpected motion sample');
       if (typeof PanGlide !== 'function' || core.PanGlide !== PanGlide || native.PanGlide !== PanGlide)
         throw Error('PanGlide exports do not resolve');
       if (typeof VelocityTracker !== 'function' || core.VelocityTracker !== VelocityTracker ||
           native.VelocityTracker !== VelocityTracker || native.timing !== timing || core.sample !== sample)
         throw Error('Portable motion exports do not resolve');`,
    ],
    { cwd: project },
  );
  const installed = join(project, 'node_modules/ludic-canvas');
  execFileSync(process.execPath, ['tools/engine/differential.ts', join(installed, 'assets/engine.wasm')], {
    cwd: root,
    stdio: 'inherit',
  });
  const metadata = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  const bin = join(installed, metadata.bin['ludic-canvas']);
  await access(join(project, 'node_modules/.bin', process.platform === 'win32' ? 'ludic-canvas.cmd' : 'ludic-canvas'));
  const imported = await import(pathToFileURL(join(installed, 'dist/index.js')).href);
  const core = await import(pathToFileURL(join(installed, 'dist/core.js')).href);
  const native = await import(pathToFileURL(join(installed, 'dist/native.js')).href);
  if (typeof core.createPortableUI !== 'function' || typeof native.createNativeUI !== 'function')
    throw new Error('Portable entry points do not resolve');
  if (typeof imported.createUI !== 'function') throw new Error('Root exports do not resolve');
  for (const name of [
    'Button',
    'Switch',
    'Slider',
    'Tabs',
    'Tab',
    'Dialog',
    'ScrollArea',
    'TextInput',
    'TextArea',
    'useUIRoot',
  ])
    if (typeof imported[name] !== 'function') throw new Error(`Packed control does not resolve: ${name}`);
  await Promise.all(Object.values(imported.defaultAssets).map((url) => access(new URL(url))));
  await copyFile(join(root, 'tests/fixtures/fixture.woff2'), join(project, 'fonts/input.woff2'));
  await writeFile(
    join(project, 'ludic-canvas.fonts.json'),
    JSON.stringify({
      output: 'public/fonts',
      fonts: [{ name: 'interface', source: 'fonts/input.woff2' }],
    }),
  );
  const args = [bin, 'fonts'];
  const environment = { ...process.env, PATH: join(staging, 'no-native-tools') };
  const run = () =>
    execFileSync(process.execPath, args, {
      cwd: project,
      env: environment,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  if (!run().includes('Generated interface')) throw new Error('Packaged CLI did not generate the atlas');
  if (!run().includes('Cached interface')) throw new Error('Packaged CLI did not reuse cached output');
  const metrics = JSON.parse(await readFile(join(project, 'public/fonts/interface.json'), 'utf8'));
  if (!metrics.glyphs.some((glyph) => glyph.unicode === 63)) throw new Error('Generated font has no fallback');
  await writeFile(
    join(project, 'index.html'),
    '<html><body><canvas id="ui" style="width:640px;height:480px"></canvas><script type="module" src="/main.ts"></script></body></html>',
  );
  await writeFile(
    join(project, 'main.ts'),
    `import { createElement } from 'react';
import { createMotionCompositor, createUI, Text, TextInput, TextArea, View } from 'ludic-canvas';
const player = createMotionCompositor(document.createElement('canvas'), {
  width: 240, height: 120, layers: [], timeline: { type: 'step', tracks: [] }
});
player.destroy();
const ui = await createUI({ canvas: document.querySelector<HTMLCanvasElement>('#ui')!,
  fonts: [{ name: 'interface', atlas: '/fonts/interface.png', metrics: '/fonts/interface.json' }] });
ui.render(createElement(View, null,
  createElement(Text, null, 'A?'),
  createElement(TextInput, { label: 'Player name', value: 'Ada', onValueChange() {} }),
  createElement(TextArea, { label: 'Notes', value: '', onValueChange() {} })));\n`,
  );
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build'], {
    cwd: project,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await access(join(project, 'dist/fonts/interface.png'));
  const declarations = await readFile(join(installed, 'dist/runtime/types.d.ts'), 'utf8');
  if (!declarations.includes('interface UIWheelEvent') || !declarations.includes('onWheel?'))
    throw new Error('Packed wheel declarations are missing');
  if (!(await readFile(join(installed, 'dist/platform/root-types.d.ts'), 'utf8')).includes('isPointerOverUI'))
    throw new Error('Packed root hit query is missing');
  await copyFile(join(root, 'examples/input-routing/main.tsx'), join(project, 'input-routing.tsx'));
  await writeFile(
    join(project, 'main.ts'),
    `import { mountMapSidebar } from './input-routing.tsx';
const stage = document.createElement('div');
document.body.append(stage);
await mountMapSidebar(stage, 'external', document.createElement('output'));\n`,
  );
  await writeFile(
    join(project, 'vite.config.mjs'),
    "export default { oxc: { jsx: { runtime: 'automatic', importSource: 'react' } } };\n",
  );
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build'], {
    cwd: project,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Build the exact first-run source shown in the guide, against the installed tarball.
  await copyFile(join(root, 'examples/starter/main.tsx'), join(project, 'starter.tsx'));
  await writeFile(
    join(project, 'index.html'),
    '<!doctype html><html><body><div id="root"></div><script type="module" src="/starter.tsx"></script></body></html>',
  );
  await writeFile(
    join(project, 'vite.config.mjs'),
    "export default { oxc: { jsx: { runtime: 'automatic', importSource: 'react' } } };\n",
  );
  execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build'], {
    cwd: project,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  // Copy the entire 3D project away from this checkout. All imports and assets
  // must resolve through its own dependencies and the freshly packed library.
  const survey = join(staging, 'standalone 3d project');
  await cp(join(root, 'examples/kestrel-survey'), survey, {
    recursive: true,
    filter: (source) => !source.split(/[\\/]/).some((part) => part === 'node_modules' || part === 'dist'),
  });
  const surveyPackage = JSON.parse(await readFile(join(survey, 'package.json'), 'utf8'));
  surveyPackage.dependencies['ludic-canvas'] = join(staging, packed.filename);
  await writeFile(join(survey, 'package.json'), JSON.stringify(surveyPackage, null, 2) + '\n');
  npm(['install', '--no-audit', '--no-fund'], survey);
  npm(['run', 'build'], survey);
  await access(join(survey, 'dist/index.html'));
  // Exercise the real packaged initializer. Each generated project installs its
  // own dependencies and builds against this exact tarball, outside the checkout.
  for (const template of ['canvas2d', 'three']) {
    const generated = join(staging, `initialized ${template} game`);
    execFileSync(process.execPath, [bin, 'init', generated, '--template', template], {
      cwd: staging,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const pkg = JSON.parse(await readFile(join(generated, 'package.json'), 'utf8'));
    pkg.dependencies['ludic-canvas'] = join(staging, packed.filename);
    await writeFile(join(generated, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    npm(['install', '--no-audit', '--no-fund'], generated);
    npm(['run', 'build'], generated);
    await access(join(generated, 'dist/index.html'));
    await access(join(generated, 'src/fonts/generated/interface.png'));
  }
  console.log(
    `Packed consumer verified: font CLI/cache, existing starters, independent Three.js project and both initialized projects (${packed.size} package bytes)`,
  );
} catch (error) {
  if (error.stderr) console.error(error.stderr.toString());
  throw error;
} finally {
  await rm(staging, { recursive: true, force: true });
}
