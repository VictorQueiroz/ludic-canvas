/** Per-resource fetch and GPU-upload limits, owned by a UI root. */
export interface ResourceLimits {
  /** Maximum downloaded bytes for each image, atlas, metrics file or layout module. Default: 32 MiB. */
  maxBytes: number;
  /** Maximum uploaded image/atlas dimension, also capped by the GPU. Default: 8192. */
  maxTextureSize: number;
  /** Maximum concurrent image fetch/decode/upload tasks. Default: 4. */
  maxConcurrentLoads: number;
  /** Combined RGBA font atlas allocation per root. Default: 64 MiB. */
  maxFontBytes: number;
}

export const defaultResourceLimits: Readonly<ResourceLimits> = Object.freeze({
  maxBytes: 32 * 1024 * 1024,
  maxTextureSize: 8192,
  maxConcurrentLoads: 4,
  maxFontBytes: 64 * 1024 * 1024,
});

export function positive(value: number, name: string) {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive finite number`);
}

/** The defaults with valid overrides. */
export function resourceLimits(overrides?: Partial<ResourceLimits>): Readonly<ResourceLimits> {
  const limits = { ...defaultResourceLimits, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    positive(value, `resourceLimits.${name}`);
    if (!Number.isSafeInteger(value)) throw new Error(`resourceLimits.${name} must be an integer`);
  }
  return limits;
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
}

/** Bound streamed responses as well as Content-Length; URLs retain browser CORS semantics. */
export async function fetchBytes(
  url: string,
  {
    signal,
    maxBytes = defaultResourceLimits.maxBytes,
    label = 'Resource',
  }: {
    signal?: AbortSignal;
    maxBytes?: number;
    label?: string;
  } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  throwIfAborted(signal);
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${label} failed: ${response.status} ${url}`);
  const tooLarge = () => new Error(`${label} exceeds the ${maxBytes}-byte resource limit: ${url}`);
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) throw tooLarge();
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  throwIfAborted(signal);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** A root-owned load pool. Queued work is canceled before it allocates resources. */
export class LoadQueue {
  #active = 0;
  readonly #pending: (() => void)[] = [];
  readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  run<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let canceled = signal.aborted;
      let task: (() => void) | undefined;
      const cancel = () => {
        canceled = true;
        if (task) {
          const index = this.#pending.indexOf(task);
          if (index >= 0) this.#pending.splice(index, 1);
        }
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      if (canceled) {
        cancel();
        return;
      }
      task = () => {
        signal.removeEventListener('abort', cancel);
        if (canceled) return;
        this.#active++;
        Promise.resolve()
          .then(work)
          .finally(() => {
            this.#active--;
            this.#drain();
          })
          .then(resolve, reject);
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.#pending.push(task);
      this.#drain();
    });
  }
  #drain() {
    while (this.#active < this.limit) {
      const task = this.#pending.shift();
      if (!task) return;
      task();
    }
  }
}
