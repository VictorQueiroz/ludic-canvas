/** Check an export against its declaration: an exported wasm function reports its parameter count as `length`. */
export function exportsFunction(exports: WebAssembly.Exports, name: string, parameters: number) {
  const entry = exports[name];
  return typeof entry === 'function' && entry.length === parameters;
}

/** What the linker gives every reactor module: its memory and the call that runs static constructors. */
export type ReactorExports = { memory: WebAssembly.Memory; _initialize(): void };

export function isReactor(exports: WebAssembly.Exports): exports is ReactorExports {
  return exports.memory instanceof WebAssembly.Memory && exportsFunction(exports, '_initialize', 0);
}
