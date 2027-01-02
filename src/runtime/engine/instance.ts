import { isReactor } from '../../wasm/exports.ts';
import { startNow } from '../../wasm/load.ts';

type Instance = { readonly exports: WebAssembly.Exports };
// The adapter module is loaded once per execution realm, never per root.
let shared: { module: WebAssembly.Module; instance: Instance } | undefined;
export function threadInstance(module: WebAssembly.Module) {
  return withThreadInstance(module, (instance) => instance);
}

export function withThreadInstance<T>(module: WebAssembly.Module, accept: (instance: Instance) => T): T {
  if (shared) {
    if (shared.module !== module) throw new Error('A different engine module is active on this thread');
    return accept(shared.instance);
  }
  const instance = { exports: startNow(module, isReactor) };
  const result = accept(instance);
  if (result !== undefined) shared = { module, instance };
  return result;
}
