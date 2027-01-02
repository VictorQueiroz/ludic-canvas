#!/usr/bin/env node
// Runs the pinned clang-tidy over first-party C++ through each CMake project's
// own compile_commands.json, so the analysis sees the flags the build uses.
//
//   npm run lint:cpp                    every project this machine can configure
//   npm run lint:cpp -- engine layout   exactly these; an unavailable one fails
//
// CLANG_TIDY overrides the managed binary (the version must still match) and
// LUDIC_LINT_JOBS the number of parallel processes.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { wasmToolchain } from './wasi.ts';

type Configuration = { args: string[]; missing?: undefined } | { missing: string };
type Project = {
  source: string;
  /** Git pathspecs. Each tracked source must be compiled by the project. */
  sources: string[];
  /** Tracked sources the project does not compile, each with the reason. */
  except?: Record<string, string>;
  /** A target whose generated headers the sources include. */
  generated?: string;
  prepare?: () => Promise<void>;
  configure: () => Configuration;
};
type Unit = { name: string; build: string; file: string };
type Result = { name: string; file: string; passed: boolean; output: string };

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const toolchain = join(root, '.toolchain');
const jobs = Number(process.env.LUDIC_LINT_JOBS ?? Math.min(4, availableParallelism()));
if (!Number.isInteger(jobs) || jobs < 1) throw new Error('LUDIC_LINT_JOBS must be a positive integer');

const succeeds = (command: string, args: string[]): boolean => {
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const needsWasm = 'needs a WASI toolchain: run `npm run toolchain`, or native/engine/check.sh on Linux';
// cmake/toolchains/wasm32-wasip1.cmake adds these for shipped modules; the bare SDK does not.
const shipped = '-fno-exceptions -fno-rtti -msimd128 -mbulk-memory -mnontrapping-fptoint';
const wasm = (fallback: string, flags?: string) => (): Configuration => {
  const found = wasmToolchain(fallback);
  if (!found) return { missing: needsWasm };
  return {
    args: [`-DCMAKE_TOOLCHAIN_FILE=${found.file}`, ...(found.bare && flags ? [`-DCMAKE_CXX_FLAGS=${flags}`] : [])],
  };
};

const projects: Record<string, Project> = {
  engine: {
    source: 'native/engine',
    sources: ['native/engine/*.cpp'],
    except: { 'native/engine/diagnostics.cpp': 'WASI only; the engine-wasm project covers it' },
    generated: 'motion-vectors',
    prepare: fetchYoga,
    configure: () => ({ args: [] }),
  },
  'engine-wasm': {
    source: 'native/engine',
    sources: ['native/engine/*.cpp'],
    generated: 'motion-vectors',
    prepare: fetchYoga,
    configure: wasm('wasm32-wasip1.cmake'),
  },
  platform: {
    source: 'native/platform',
    sources: ['native/platform/*.cpp'],
    except: { 'native/platform/web.cpp': 'WASI only; covered by platform-wasm' },
    configure: () => ({ args: [] }),
  },
  'platform-wasm': {
    source: 'native/platform',
    sources: ['native/platform/web.cpp', 'native/platform/lane.cpp', 'native/platform/services/*.cpp'],
    configure: wasm('wasm32-wasip1.cmake'),
  },
  compositor: {
    source: 'native/compositor',
    sources: ['native/compositor/*.cpp'],
    except: { 'native/compositor/web.cpp': 'WASI only; the compositor-web project covers it' },
    configure: () => ({ args: [] }),
  },
  'compositor-macos': {
    source: 'native/compositor',
    sources: ['native/compositor/macos/*.mm'],
    configure: () => (process.platform === 'darwin' ? { args: [] } : { missing: 'needs macOS' }),
  },
  'compositor-web': {
    source: 'native/compositor',
    sources: ['native/compositor/web.cpp', 'native/compositor/painter.cpp', 'native/compositor/wire.cpp'],
    configure: wasm('wasm32-wasip1.cmake'),
  },
  layout: {
    source: '.',
    sources: ['native/layout/*.cpp', 'native/runtime/*.cpp'],
    configure: wasm('wasm32-wasip1.cmake', shipped),
  },
  fontgen: {
    source: 'tools/fontgen/wasm',
    sources: ['tools/fontgen/wasm/*.cpp'],
    configure: wasm('fontgen-wasi.cmake', shipped),
  },
  shaping: {
    source: 'tools/shaping',
    sources: ['tools/shaping/*.cpp'],
    configure: () =>
      succeeds('pkg-config', ['--exists', 'harfbuzz'])
        ? { args: [] }
        : { missing: 'needs pkg-config and the HarfBuzz development files' },
  },
  desktop: {
    source: 'native/desktop',
    // Without what is inside its directories.
    sources: [':(glob)native/desktop/*.cpp'],
    configure: () =>
      existsSync(join(toolchain, 'native/hermes-build'))
        ? { args: ['-G', 'Ninja'] }
        : { missing: 'needs the dependencies `npm run native:build:desktop` prepares' },
  },
  'desktop-linux': {
    source: 'native/desktop',
    sources: ['native/desktop/linux/*.cpp'],
    configure: () => {
      if (process.platform !== 'linux') return { missing: 'needs Linux' };
      if (!succeeds('pkg-config', ['--exists', 'gtk4 >= 4.14'])) return { missing: 'needs GTK 4.14 or newer' };
      return existsSync(join(toolchain, 'native/hermes-build'))
        ? { args: ['-G', 'Ninja'] }
        : { missing: 'needs the dependencies `npm run native:build:desktop` prepares' };
    },
  },
  'desktop-windows': {
    source: 'native/desktop',
    sources: ['native/desktop/windows/*.cpp'],
    configure: () => {
      if (process.platform !== 'win32') return { missing: 'needs Windows' };
      return existsSync(join(toolchain, 'native/hermes-build'))
        ? { args: ['-G', 'Ninja', '-DCMAKE_C_COMPILER=clang', '-DCMAKE_CXX_COMPILER=clang++'] }
        : { missing: 'needs the dependencies `npm run native:build:desktop` prepares' };
    },
  },
  portable: {
    source: 'native/portable',
    sources: ['native/portable/*.cpp', 'native/portable/*.mm'],
    configure: () => {
      if (process.platform !== 'darwin') return { missing: 'needs macOS' };
      // Hermes generates some of the headers engine.cpp includes.
      return existsSync(join(toolchain, 'native/hermes-build'))
        ? { args: ['-G', 'Ninja'] }
        : { missing: 'needs the dependencies `npm run native:build` prepares' };
    },
  },
};

const field = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null ? Object.getOwnPropertyDescriptor(value, name)?.value : undefined;

function text(value: unknown, name: string): string {
  const found = field(value, name);
  if (typeof found !== 'string') throw new Error(`Expected a string ${name}`);
  return found;
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

// check.sh unpacks the same upstream revision here. Elsewhere, fetch it.
async function fetchYoga(): Promise<void> {
  const directory = join(toolchain, 'yoga');
  if (existsSync(join(directory, 'yoga/Yoga.h'))) return;
  const yoga = field(readJson(join(root, 'tools/native/dependencies.json')), 'yoga');
  const url = text(yoga, 'url');
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== text(yoga, 'sha256'))
    throw new Error('Yoga source archive checksum mismatch');
  mkdirSync(directory, { recursive: true });
  const archive = join(toolchain, 'yoga-lint.tar.gz');
  writeFileSync(archive, bytes);
  execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', directory], { stdio: 'inherit' });
  rmSync(archive);
}

function clangTidy(): string {
  const requirements = join(root, 'tools/cpp/requirements.txt');
  const version = /^clang-tidy==([\d.]+)/m.exec(readFileSync(requirements, 'utf8'))?.[1];
  if (!version) throw new Error('tools/cpp/requirements.txt does not pin clang-tidy');
  let binary = process.env.CLANG_TIDY;
  if (!binary) {
    const environment = join(toolchain, `clang-tidy-${version}`);
    const windows = process.platform === 'win32';
    const programs = join(environment, windows ? 'Scripts' : 'bin');
    binary = join(programs, windows ? 'clang-tidy.exe' : 'clang-tidy');
    if (!existsSync(binary)) {
      execFileSync(windows ? 'python' : 'python3', ['-m', 'venv', '--clear', environment], { stdio: 'inherit' });
      execFileSync(
        join(programs, windows ? 'python.exe' : 'python3'),
        ['-m', 'pip', 'install', '--quiet', '--require-hashes', '--only-binary', ':all:', '-r', requirements],
        { stdio: 'inherit' },
      );
    }
  }
  const actual = /version ([\d.]+)/.exec(execFileSync(binary, ['--version'], { encoding: 'utf8' }))?.[1];
  if (actual !== version) throw new Error(`${binary} is ${actual ?? 'unknown'}; this gate is pinned to ${version}`);
  // Exits nonzero for unknown checks and options, which clang-tidy otherwise ignores.
  for (const config of ['.clang-tidy', 'native/compositor/macos/.clang-tidy', 'native/portable/.clang-tidy'])
    execFileSync(binary, ['--verify-config', `--config-file=${join(root, config)}`], { stdio: 'inherit' });
  return binary;
}

async function prepare(name: string, project: Project, args: string[]): Promise<Unit[]> {
  const build = join(root, 'build/lint', name);
  await project.prepare?.();
  execFileSync(
    'cmake',
    [
      '--fresh',
      '-S',
      join(root, project.source),
      '-B',
      build,
      '-DCMAKE_BUILD_TYPE=Release',
      '-DCMAKE_EXPORT_COMPILE_COMMANDS=ON',
      ...args,
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  if (project.generated)
    execFileSync('cmake', ['--build', build, '--target', project.generated], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  const tracked = execFileSync('git', ['ls-files', '-z', '--', ...project.sources], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((file) => file && !project.except?.[file]);
  const commands = readJson(join(build, 'compile_commands.json'));
  if (!Array.isArray(commands)) throw new Error(`${name}: invalid compile_commands.json`);
  const compiled = new Set(
    commands.map((command: unknown) =>
      relative(root, resolve(text(command, 'directory'), text(command, 'file'))).replaceAll('\\', '/'),
    ),
  );
  const absent = tracked.filter((file) => !compiled.has(file));
  if (absent.length) throw new Error(`${name}: no target compiles ${absent.join(', ')}`);
  if (!tracked.length) throw new Error(`${name}: no sources matched`);
  return tracked.map((file) => ({ name, build, file }));
}

function analyze(binary: string, { name, build, file }: Unit): Promise<Result> {
  return new Promise((done) => {
    const child = spawn(binary, ['--quiet', '-p', build, join(root, file)], { cwd: root });
    let output = '';
    child.stdout.on('data', (data: Buffer) => (output += data.toString()));
    child.stderr.on('data', (data: Buffer) => (output += data.toString()));
    child.on('error', (error) => done({ name, file, passed: false, output: String(error) }));
    child.on('close', (code) => done({ name, file, passed: code === 0, output }));
  });
}

const requested = process.argv.slice(2);
// Apple's compiler shim resolves the SDK from the environment; clang-tidy does too.
if (process.platform === 'darwin')
  process.env.SDKROOT ??= execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' }).trim();

const queue: Unit[] = [];
for (const name of new Set(requested.length ? requested : Object.keys(projects))) {
  const project = Object.hasOwn(projects, name) ? projects[name] : undefined;
  if (!project) throw new Error(`Unknown project: ${name}`);
  const configuration = project.configure();
  if (configuration.missing !== undefined) {
    if (requested.length) throw new Error(`${name} ${configuration.missing}`);
    console.log(`- ${name} skipped: ${configuration.missing}`);
  } else queue.push(...(await prepare(name, project, configuration.args)));
}
if (!queue.length) throw new Error('clang-tidy had no files to analyze');

const binary = clangTidy();
const total = queue.length;
let failed = 0;
await Promise.all(
  Array.from({ length: jobs }, async () => {
    for (let unit = queue.shift(); unit; unit = queue.shift()) {
      const { name, file, passed, output } = await analyze(binary, unit);
      if (!passed) failed++;
      console.log(`${passed ? '✓' : '✗'} ${name}: ${file}`);
      if (!passed) console.log(output.trimEnd());
    }
  }),
);
console.log(`clang-tidy: ${total} translation units, ${failed} with findings`);
if (failed) process.exitCode = 1;
