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
  const { memory, _initialize } = instance.exports;
  if (
    !(memory instanceof WebAssembly.Memory && memory.buffer instanceof ArrayBuffer) ||
    typeof _initialize !== 'function'
  )
    throw new Error('Unsupported engine instance');
  _initialize();
  const result = accept(instance);
  if (result !== undefined) shared = { module, instance };
  return result;
}
