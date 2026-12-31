// The adapter module is loaded once per execution realm, never per root.
let shared: WebAssembly.Instance | undefined;
export function threadInstance(module: WebAssembly.Module) {
  if (shared) return shared;
  const instance = new WebAssembly.Instance(module);
  const { memory, _initialize } = instance.exports;
  if (
    !(memory instanceof WebAssembly.Memory && memory.buffer instanceof ArrayBuffer) ||
    typeof _initialize !== 'function'
  )
    throw new Error('Unsupported engine instance');
  _initialize();
  shared = instance;
  return instance;
}
