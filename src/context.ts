import { AnimatedValue } from './runtime/motion/animated-value.ts';
import type { AnimatedValueSystem } from './runtime/motion/values.ts';
import { createContext, useContext, useInsertionEffect, useState } from 'react';
import type { UIRoot } from './platform/root-types.ts';

/** Internal provider; each createUI().render() supplies its own root. */
export const UIRootContext = createContext<UIRoot | undefined>(undefined);

/** Access the owning root inside a component rendered by createUI(). No global root is used. */
export function useUIRoot(): UIRoot {
  const root = useContext(UIRootContext);
  if (!root) throw new Error('useUIRoot must be used inside createUI().render()');
  return root;
}

export const AnimatedContext = createContext<AnimatedValueSystem | undefined>(undefined);

/** A scalar owned by this component, sampled by its UI root without React updates. */
export function useAnimatedValue(initial: number): AnimatedValue {
  const system = useContext(AnimatedContext);
  if (!system) throw new Error('useAnimatedValue requires a Ludic Canvas root');
  const [value] = useState(() => new AnimatedValue(system, initial));
  // Dispose on actual removal, not during StrictMode layout effect replay.
  useInsertionEffect(() => () => value.destroy(), [value]);
  return value;
}
