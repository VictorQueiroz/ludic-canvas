import { prepareEngine } from 'ludic-canvas/engine';
import engine from 'ludic-canvas/engine.wasm?url';

// Call once per thread. Pass false to download nothing and use TypeScript alone.
export async function start(enabled: boolean) {
  const runtime = await prepareEngine(enabled ? () => WebAssembly.compileStreaming(fetch(engine)) : undefined);
  // 'wasm-mirror', or 'typescript' with the reason the engine could not start.
  if (runtime.reason) console.warn('Optional engine unavailable', runtime.reason);
  return runtime;
}
