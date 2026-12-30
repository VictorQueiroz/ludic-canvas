import type { PlatformHost } from './host.ts';

// Keep the wire snapshot, not the nodes: a clip or editor can change in place.
export function nativeSemantics(send: (json: string) => void) {
  let previous: string | undefined;
  const sync: PlatformHost['syncSemantics'] = (nodes) => {
    const json = JSON.stringify(nodes);
    if (json === previous) return;
    previous = undefined;
    send(json);
    previous = json;
  };
  return Object.assign(sync, {
    invalidate() {
      previous = undefined;
    },
  });
}
