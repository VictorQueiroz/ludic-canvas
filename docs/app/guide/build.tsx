import { Code } from '../code.tsx';

export function Build() {
  return (
    <>
      <Code lang="bash" title="Terminal">{`git clone https://github.com/VictorQueiroz/ludic-canvas.git
cd ludic-canvas
npm ci
npm run dev
npm run check

# Optional: rebuild Yoga with raw Clang/LLVM (no Emscripten)
npm run toolchain -- --llvm /path/to/llvm
npm run wasm
npm run fontgen:wasm

# Build the distributable package
npm pack`}</Code>
      <p>
        Node 24 or newer is required for repository tooling. The native build needs CMake 3.28+, LLVM with wasm32 and
        wasm-ld. The bootstrap downloads SHA-256-pinned WASI sysroot and compiler-rt inputs. Yoga sources are pinned by
        version and hash. The committed layout module lets consumers and Vercel build without the native toolchain.
      </p>
      <p>
        The public repository uses a fresh history and contains the library, generic examples, font notices and
        reproducible build sources. The API reference is generated from emitted TypeScript declarations during every
        documentation build. Run <code>npm run check</code> before a release. The Vercel project builds{' '}
        <code>npm run docs:build</code> and serves <code>site/</code> from the repository root.
      </p>
      <p>
        Compatibility: React 19.3.1 is the tested peer version; react-reconciler 0.34.0 is pinned. Browser requirements
        include WebAssembly SIMD/bulk-memory, WebGL 1 or 2, createImageBitmap and Pointer Events. CI exercises Chromium,
        Firefox and WebKit with desktop and mobile-emulated viewports. Physical device certification remains
        application-owned; see <a href="#production">Production support & limits</a>.
      </p>
    </>
  );
}
