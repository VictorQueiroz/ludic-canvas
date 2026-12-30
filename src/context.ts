import { createContext, useContext, useSyncExternalStore } from 'react';
import type { UIRoot } from './platform/root-types.ts';

/** Internal provider; each createUI().render() supplies its own root. */
export const UIRootContext = createContext<UIRoot | undefined>(undefined);

/** Access the owning root inside a component rendered by createUI(). No global root is used. */
export function useUIRoot(): UIRoot {
  const root = useContext(UIRootContext);
  if (!root) throw new Error('useUIRoot must be used inside createUI().render()');
  return root;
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
