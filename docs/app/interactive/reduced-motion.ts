import { useState, useSyncExternalStore } from 'react';

const query = '(prefers-reduced-motion: reduce)';
const subscribe = (changed: () => void) => {
  const media = matchMedia(query);
  media.addEventListener('change', changed);
  return () => media.removeEventListener('change', changed);
};

/** The system's preference until the visitor makes a choice. */
export function useReducedMotion() {
  const system = useSyncExternalStore(
    subscribe,
    () => matchMedia(query).matches,
    () => false,
  );
  const [choice, choose] = useState<boolean>();
  return [choice ?? system, choose] as const;
}
