// Finds a WebAssembly toolchain for first-party C++.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const toolchain = join(root, '.toolchain');

// The WASI SDK archive native/engine/check.sh verifies, or the sysroot from
// `npm run toolchain` with the host's LLVM.
export function wasmToolchain(fallback: string): { file: string; bare?: boolean } | undefined {
  const sdk = existsSync(toolchain)
    ? readdirSync(toolchain)
        .filter((name) => /^wasi-sdk-34\./.test(name))
        .map((name) => join(toolchain, name, 'share/cmake/wasi-sdk-p1.cmake'))
        .find((file) => existsSync(file))
    : undefined;
  if (sdk) return { file: sdk, bare: true };
  if (existsSync(join(toolchain, 'toolchain.cmake'))) return { file: join(root, 'cmake/toolchains', fallback) };
  return undefined;
}
