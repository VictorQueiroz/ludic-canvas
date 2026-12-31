import { isReactor } from '../../wasm/exports.ts';

// The adapter module is loaded once per execution realm, never per root.
let shared: { module: WebAssembly.Module; instance: WebAssembly.Instance } | undefined;
export function threadInstance(module: WebAssembly.Module) {
  return withThreadInstance(module, (instance) => instance);
}

export function withThreadInstance<T>(module: WebAssembly.Module, accept: (instance: WebAssembly.Instance) => T): T {
  if (shared) {
    if (shared.module !== module) throw new Error('A different engine module is active on this thread');
    return accept(shared.instance);
  }
  const instance = new WebAssembly.Instance(module);
  const { exports } = instance;
  if (!isReactor(exports) || !(exports.memory.buffer instanceof ArrayBuffer))
    throw new Error('Unsupported engine instance');
  exports._initialize();
  const result = accept(instance);
  if (result !== undefined) shared = { module, instance };
  return result;
}
