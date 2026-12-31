/** The fields of a React fiber that identity reads; the reconciler passes fibers as handles. */
interface Fiber {
  tag: number;
  key: string | null;
  index: number;
  type: unknown;
  return: Fiber | null;
}

/** HostRoot, HostPortal, HostComponent, HostHoistable and HostSingleton: fibers that own a host parent. */
const hostTags = new Set([3, 4, 5, 26, 27]);

export type Identity = readonly (readonly [slot: string | number, type: unknown])[];

const slot = (fiber: Fiber) => [fiber.key === null ? fiber.index : `key:${fiber.key}`, fiber.type] as const;

/** The identity of the host node a fiber renders; undefined for a handle that is not a fiber. */
export function identityOf(handle: unknown): Identity | undefined {
  let fiber = handle as Fiber | null;
  if (!fiber || typeof fiber !== 'object' || typeof fiber.tag !== 'number') return undefined;
  const path = [slot(fiber)];
  for (fiber = fiber.return; fiber && !hostTags.has(fiber.tag); fiber = fiber.return) path.push(slot(fiber));
  return path;
}

/** A sibling lookup key, not a substitute for checking wrapper component types. */
export function identitySlot(path: Identity): string {
  return JSON.stringify(path.map(([slot]) => slot));
}

export function sameIdentity(a: Identity | undefined, b: Identity | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.length === b.length &&
    a.every((entry, i) => entry[0] === b[i]?.[0] && entry[1] === b[i]?.[1])
  );
}
