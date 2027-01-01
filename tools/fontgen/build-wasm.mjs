import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectShape, object, optional, parseJson, string } from '../lib/json.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sdk = process.env.LC_WASI_SDK;
const build = resolve(root, process.argv[2] ?? 'build/fontgen-wasm');
const assets = resolve(root, process.argv[3] ?? 'assets');
execFileSync(
  'cmake',
  [
    '-S',
    resolve(root, 'tools/fontgen/wasm'),
    '-B',
    build,
    `-DLC_ASSET_DIR=${assets}`,
    `-DCMAKE_TOOLCHAIN_FILE=${resolve(root, 'cmake/toolchains/fontgen-wasi.cmake')}`,
    '-DCMAKE_BUILD_TYPE=Release',
  ],
  { stdio: 'inherit' },
);
execFileSync('cmake', ['--build', build, '-j', '2'], { stdio: 'inherit' });
const bytes = readFileSync(resolve(assets, 'fontgen.wasm'));
chmodSync(resolve(assets, 'fontgen.wasm'), 0o644);
const toolchain = sdk
  ? {
      clangVersion: execFileSync(resolve(sdk, 'bin/clang'), ['--version'], { encoding: 'utf8' }).split('\n')[0],
      wasiSdk: basename(sdk).split('.')[0],
    }
  : expectShape(
      parseJson(readFileSync(resolve(root, '.toolchain/toolchain.json'), 'utf8')),
      object({ clangVersion: optional(string), wasiSdk: string }),
      'toolchain description; run npm run toolchain',
    );
writeFileSync(
  resolve(assets, 'fontgen-provenance.json'),
  JSON.stringify(
    {
      source: 'tools/fontgen/wasm',
      sourceSha256: createHash('sha256')
        .update(readFileSync(resolve(root, 'tools/fontgen/wasm/main.cpp')))
        .digest('hex'),
      target: 'wasm32-wasip1 command, SIMD, bulk memory, exception handling',
      compiler: toolchain.clangVersion,
      wasiSdk: toolchain.wasiSdk,
      dependencies: {
        freetype: '2.14.3',
        brotli: '1.1.0',
        msdfgen: '1874bcf7d9624ccc85b4bc9a85d78116f690f35b',
        'msdf-atlas-gen': '1.4',
      },
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    },
    null,
    2,
  ) + '\n',
);
