// The adapter module is loaded once per execution realm, never per root.
let shared: { module: WebAssembly.Module; instance: WebAssembly.Instance } | undefined;
export function threadInstance(module: WebAssembly.Module) {
  if (shared) {
    if (shared.module !== module) throw new Error('A different engine module is active on this thread');
    return shared.instance;
  }
  const instance = new WebAssembly.Instance(module);
  const { memory, _initialize } = instance.exports;
  if (
    !(memory instanceof WebAssembly.Memory && memory.buffer instanceof ArrayBuffer) ||
    typeof _initialize !== 'function'
  )
    throw new Error('Unsupported engine instance');
  _initialize();
  shared = { module, instance };
  return instance;
}
