// Builds ANGLE, which gives the compositor OpenGL ES over Metal on macOS and over Direct3D 11 on Windows.
// Linux has OpenGL ES of its own.
//
//   npm run native:angle
//   npm run native:angle -- --recipe     only names what this platform's build is made of
//
// Sources are Git commits, whose names are checksums. Tools are the ones that ANGLE itself builds with. The
// libraries and their licenses go to .toolchain/native/angle, and stay there until the pins or the
// arguments of the platform change.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pins from './angle.json' with { type: 'json' };

const toolchain = resolve(import.meta.dirname, '../../.toolchain');
const source = join(toolchain, 'angle-src');
const output = join(toolchain, 'native/angle');

const common = [
  'is_debug=false',
  'is_official_build=true',
  'is_component_build=false',
  'symbol_level=0',
  'chrome_pgo_phase=0',
  'use_siso=false',
  'use_remoteexec=false',
  'use_custom_libcxx=false',
  'clang_use_chrome_plugins=false',
  'treat_warnings_as_errors=false',
  'enable_rust=false',
  'enable_rust_cxx=false',
  'enable_chromium_prelude=false',
  'angle_build_tests=false',
  'build_angle_deqp_tests=false',
  'angle_enable_vulkan=false',
  'angle_enable_gl=false',
  'angle_enable_wgpu=false',
  'angle_enable_null=false',
  'angle_enable_swiftshader=false',
  'angle_enable_cl=false',
  'angle_enable_glsl=false',
  'angle_enable_perfetto=false',
  'angle_has_frame_capture=false',
  'angle_has_rapidjson=false',
  'angle_has_histograms=false',
  'angle_has_astc_encoder=false',
];
const platforms = {
  darwin: {
    arguments: ['target_cpu="arm64"', 'angle_enable_metal=true', 'mac_deployment_target="26.0"', 'enable_dsyms=false'],
    libraries: ['libEGL.dylib', 'libGLESv2.dylib'],
    python: 'python3',
  },
  win32: {
    arguments: ['target_cpu="x64"', 'angle_enable_d3d9=false', 'angle_enable_d3d11=true'],
    libraries: ['libEGL.dll', 'libGLESv2.dll', 'd3dcompiler_47.dll'],
    python: 'python',
  },
};

/** What is not needed here but that the build files ask for. */
const declined = [
  'checkout_angle_cl_deps',
  'checkout_angle_dawn_deps',
  'checkout_angle_internal',
  'checkout_angle_mesa',
  'checkout_angle_partition_alloc',
  'checkout_angle_restricted_traces',
  'checkout_extra_traces',
  'generate_location_tags',
];

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 */
function run(command, args, cwd) {
  console.log(`[angle] ${command} ${args.join(' ')}`);
  // Windows: the Visual Studio of this machine, not one that only Google can download.
  execFileSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, DEPOT_TOOLS_WIN_TOOLCHAIN: '0' } });
}

/** @param {string} directory */
const head = (directory) =>
  existsSync(join(directory, '.git'))
    ? execFileSync('git', ['rev-parse', '--verify', '--quiet', 'FETCH_HEAD'], {
        cwd: directory,
        encoding: 'utf8',
      }).trim()
    : undefined;

/**
 * @param {string} directory
 * @param {{ url: string; revision: string }} pin
 */
async function checkout(directory, { url, revision }) {
  if (head(directory) !== revision) {
    await mkdir(directory, { recursive: true });
    run('git', ['init', '--quiet'], directory);
    run('git', ['fetch', '--quiet', '--depth', '1', url, revision], directory);
  }
  // By force, as windows() changes files of the sources.
  run('git', ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--force', revision], directory);
}

/**
 * Downloads a file once, and checks it.
 * @param {string} name
 * @param {{ url: string; sha256: string }} pin
 */
async function download(name, { url, sha256 }) {
  const archive = join(toolchain, 'downloads', `angle-${name}-${sha256.slice(0, 12)}`);
  await mkdir(dirname(archive), { recursive: true });
  if (!existsSync(archive)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    await writeFile(archive, new Uint8Array(await response.arrayBuffer()));
  }
  const digest = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex');
  if (digest !== sha256) {
    // Otherwise every later build would find the same bad file.
    await rm(archive);
    throw new Error(`${name}: checksum mismatch`);
  }
  return archive;
}

/**
 * @param {string} name
 * @param {{ url: string; sha256: string }} pin
 * @param {string} directory
 */
async function unpack(name, pin, directory) {
  const archive = await download(name, pin);
  await mkdir(directory, { recursive: true });
  // The tar of macOS and Windows reads zip files too. Git for Windows has another, which does not, and which takes
  // the letter of a drive for the name of a computer.
  const { SystemRoot = 'C:\\Windows' } = process.env;
  run(
    process.platform === 'win32' ? join(SystemRoot, 'System32', 'tar.exe') : 'tar',
    ['-xf', archive, '-C', directory],
    toolchain,
  );
}

/** Licenses of what is in the libraries. Zlib's and Abseil's are also in them. */
async function licenses() {
  const wanted = ['LICENSE', 'src', 'third_party/abseil-cpp/LICENSE', 'third_party/zlib/LICENSE'];
  for (const from of wanted) {
    const whole = join(source, from);
    const files = (await stat(whole)).isFile()
      ? [from]
      : (await readdir(whole, { recursive: true })).map((file) => join(from, file));
    for (const file of files) {
      if (!/(^|[\\/])(LICENSE|COPYING|NOTICE)[^\\/]*$/i.test(file) || /[\\/]tests[\\/]/.test(file)) continue;
      const destination = join(output, 'licenses', file);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(source, file), destination);
    }
  }
}

/** What only the build files for Windows ask for. */
async function windows() {
  const { sdk, sources } = pins.windows;
  for (const [path, pin] of Object.entries(sources)) await checkout(join(source, path), pin);
  // They name the newest SDK, which Visual Studio need not have.
  for (const [file, named, own] of /** @type {const} */ ([
    ['build/vs_toolchain.py', /^SDK_VERSION = '.*'$/m, `SDK_VERSION = '${sdk.version}'`],
    ['build/toolchain/win/setup_toolchain.py', /^SDK_VERSION = '.*'$/m, `SDK_VERSION = '${sdk.version}'`],
    ['build/config/win/BUILD.gn', /NTDDI_VERSION=NTDDI_\w+/, `NTDDI_VERSION=${sdk.name}`],
  ])) {
    const text = await readFile(join(source, file), 'utf8');
    if (!named.test(text)) throw new Error(`${file} names no SDK`);
    await writeFile(join(source, file), text.replace(named, own));
  }
  // The date of the build is that of the sources and this number.
  await mkdir(join(source, 'chrome'), { recursive: true });
  await writeFile(join(source, 'chrome/VERSION'), 'MAJOR=0\nMINOR=0\nBUILD=0\nPATCH=0\n');
}

/** What this platform's libraries are made of. A change for the other one does not count. */
function plan() {
  const { platform } = process;
  if (platform !== 'darwin' && platform !== 'win32') throw new Error('ANGLE is only for macOS and Windows');
  const { libraries, python, arguments: own } = platforms[platform];
  const tools = pins.tools[platform];
  const args = [...common, ...own];
  const made = { sources: pins.sources, tools, args, ...(platform === 'win32' && { windows: pins.windows }) };
  const recipe = createHash('sha256').update(JSON.stringify(made)).digest('hex');
  return { platform, libraries, python, tools, args, recipe };
}

/** The folder of the libraries, built if need be. */
export async function angle() {
  const { platform, libraries, python, tools, args, recipe } = plan();
  const record = join(output, 'angle-build.json');
  if (existsSync(record)) {
    /** @type {unknown} */
    const built = JSON.parse(await readFile(record, 'utf8'));
    if (typeof built === 'object' && built !== null && 'recipe' in built && built.recipe === recipe) return output;
  }
  const { angle: main, ...rest } = pins.sources;
  await checkout(source, main);
  for (const [path, pin] of Object.entries(rest)) await checkout(join(source, path), pin);
  if (platform === 'win32') await windows();
  await unpack('clang.tar.xz', tools.clang, join(source, 'third_party/llvm-build/Release+Asserts'));
  if ('objdump' in tools)
    await unpack('objdump.tar.xz', tools.objdump, join(source, 'third_party/llvm-build/Release+Asserts'));
  if ('rc' in tools)
    await copyFile(await download('rc.exe', tools.rc), join(source, 'build/toolchain/win/rc/win/rc.exe'));
  await unpack('gn.zip', tools.gn, join(source, 'third_party/gn'));
  // What ANGLE's own checkout tool writes.
  await writeFile(join(source, 'build/config/gclient_args.gni'), declined.map((name) => `${name} = false\n`).join(''));
  await writeFile(join(source, 'build/util/LASTCHANGE'), `LASTCHANGE=${main.revision}\nLASTCHANGE_YEAR=2026\n`);
  await writeFile(join(source, 'build/util/LASTCHANGE.committime'), '0');
  await mkdir(join(source, 'out/ludic'), { recursive: true });
  await writeFile(join(source, 'out/ludic/args.gn'), `${args.join('\n')}\n`);
  run(join(source, 'third_party/gn/gn'), ['gen', 'out/ludic', `--script-executable=${python}`], source);
  run('ninja', ['-C', 'out/ludic', '-j', process.env.LUDIC_NATIVE_JOBS ?? '2', 'libEGL', 'libGLESv2'], source);
  await mkdir(output, { recursive: true });
  /** @type {Record<string, { bytes: number; sha256: string }>} */
  const files = {};
  for (const name of libraries) {
    const bytes = await readFile(join(source, 'out/ludic', name));
    await writeFile(join(output, name), bytes);
    files[name] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }
  await licenses();
  await writeFile(record, `${JSON.stringify({ revision: main.revision, recipe, args, files }, null, 2)}\n`);
  return output;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv.includes('--recipe')) console.log(plan().recipe);
  else console.log(await readFile(join(await angle(), 'angle-build.json'), 'utf8'));
}
