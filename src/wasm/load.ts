// Compiles and starts every WebAssembly module of the package, on a page, in a worker and in Node.js. The
// modules stay separate files with separate adapters. imports.ts lists what each one asks of its host.
import { fetchBytes, throwIfAborted } from '../resources.ts';
import { isReactor, type ReactorExports } from './exports.ts';

type Exports<Own> = WebAssembly.Exports & ReactorExports & Own;
type Matches<Own> = (exports: WebAssembly.Exports) => exports is WebAssembly.Exports & Own;

interface Options {
  signal?: AbortSignal;
  maxBytes?: number;
  label?: string;
}

/** Fetches and compiles a module, which can then be started any number of times. */
export async function fetchModule(url: string, options: Options = {}) {
  return WebAssembly.compile(await fetchBytes(url, options));
}
/** The same for an application that may bring the bytes itself. */
export async function compile(source: string | ArrayBuffer | Uint8Array, options: Options = {}) {
  if (typeof source === 'string') return fetchModule(source, options);
  throwIfAborted(options.signal);
  return WebAssembly.compile(source as BufferSource);
}

/** `loaded` gets the exports before static constructors run, because those can already call an import. */
function begin<Own>(
  { exports }: WebAssembly.Instance,
  matches: Matches<Own>,
  loaded?: (exports: Exports<Own>) => void,
) {
  if (!isReactor(exports) || !matches(exports)) throw new Error('Unsupported WebAssembly module');
  loaded?.(exports);
  exports._initialize();
  return exports;
}

/** Starts an instance with its imports. They can use its memory once `loaded` has been called. */
export async function start<Own>(
  module: WebAssembly.Module,
  imports: WebAssembly.Imports,
  matches: Matches<Own>,
  loaded: (exports: Exports<Own>) => void,
) {
  return begin(await WebAssembly.instantiate(module, imports), matches, loaded);
}

/** Starts an instance of a module without imports before it returns. Its memory belongs to this thread alone. */
export function startNow<Own>(module: WebAssembly.Module, matches: Matches<Own>) {
  return begin(new WebAssembly.Instance(module), matches, ({ memory }) => {
    if (!(memory.buffer instanceof ArrayBuffer)) throw new Error('Unsupported shared memory');
  });
}
