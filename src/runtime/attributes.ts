// DOM writes the runtime makes every frame (semantic mirrors, editors) go through here: only a change is written.

/**
 * Set (or with undefined, remove) an attribute only when it differs. The mirrors are synced every frame; an
 * unchanged write still queues mutation records and style invalidation, which competes with the browser's own
 * scrolling (momentum, iOS bounce) on the main thread.
 */
export function attribute(element: Element, name: string, value: string | undefined) {
  if (value === undefined) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
  } else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

/** Assign a property only when it differs (tabIndex, disabled, readOnly…), for the same reason. */
export function property<T extends object, K extends keyof T>(element: T, name: K, value: T[K]) {
  if (element[name] !== value) element[name] = value;
}
