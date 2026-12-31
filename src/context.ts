import { HostedValues } from './runtime/motion/hosted-values.ts';
import { AnimatedValue } from './runtime/motion/animated-value.ts';
import type { AnimatedValueSystem } from './runtime/motion/values.ts';
import { createContext, useContext, useInsertionEffect, useState, useSyncExternalStore } from 'react';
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
  useInsertionEffect(() => {
    if (system instanceof HostedValues) system.mount(value);
    return () => value.destroy();
  }, [system, value]);
  return value;
}

const noKeyboard = () => 0;
const noSubscription = () => () => {};
/**
 * CSS pixels of the root's canvas covered by the on-screen keyboard (0 without one): pad or move content that
 * must stay visible while a field is being edited on a phone.
 */
export function useKeyboardInset(): number {
  const keyboard = useUIRoot().keyboard;
  return useSyncExternalStore(keyboard?.subscribe ?? noSubscription, keyboard?.inset ?? noKeyboard);
}
