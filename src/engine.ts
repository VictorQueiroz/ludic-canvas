import type { LayoutBackend } from './platform/contracts.ts';
import { openEngine } from './runtime/engine/adapter.ts';
import { CommitBridge } from './runtime/engine/commits.ts';
import { commitMirror, type MirroredLayout } from './runtime/engine/mirror.ts';

/** Compile once per execution thread. Only pass the trusted, matching package
 * reactor. Prefer WebAssembly.compileStreaming(fetch(url)) for browser assets.
 * TypeScript remains authoritative for rendering, layout and input. */
export async function prepareEngine(load?: () => Promise<WebAssembly.Module>) {
  let module: WebAssembly.Module | undefined;
  let reason: unknown;
  if (load) {
    try {
      const candidate = await load();
      if (
        WebAssembly.Module.imports(candidate).length ||
        !WebAssembly.Module.exports(candidate).some((e) => e.name === 'lc_commit' && e.kind === 'function')
      )
        throw new Error('Missing engine commit ABI');
      const check = openEngine(candidate, 1, 36);
      if (!check) throw new Error('Incompatible or unavailable engine');
      check.dispose();
      module = candidate;
    } catch (error) {
      reason = error;
    }
  }
  return {
    mode: module ? ('wasm-mirror' as const) : ('typescript' as const),
    reason,
    /** Attach to one owned layout before creating the portable UI. Dispose
     * after destroying that UI, including when construction throws. */
    attach(layout: LayoutBackend) {
      const owner: MirroredLayout = layout;
      if (owner[commitMirror]) throw new Error('Layout already attached');
      let root = module && openEngine(module, 1, 36);
      let commits = 0,
        bytes = 0;
      const bridge = new CommitBridge((packet) => {
        if (!root) return;
        try {
          root.commit(packet);
          commits++;
          bytes += packet.length;
        } catch (error) {
          dispose();
          throw error;
        }
      });
      function dispose() {
        if (owner[commitMirror] === bridge) delete owner[commitMirror];
        root?.dispose();
        root = undefined;
      }
      if (root) {
        try {
          owner[commitMirror] = bridge;
        } catch (error) {
          root.dispose();
          throw error;
        }
      }
      return {
        get active() {
          return !!root;
        },
        get metrics() {
          return { commits, bytes };
        },
        dispose,
      };
    },
  };
}

/** Reference Yoga layout for a portable root, independent of mirror selection. */
export { YogaLayout } from './wasm/layout.ts';
