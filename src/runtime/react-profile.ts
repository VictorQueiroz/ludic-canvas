import {
  createContext,
  createElement,
  Profiler,
  useContext,
  type ProfilerOnRenderCallback,
  type ReactElement,
} from 'react';

/** Set to false to compile out region wrappers in non-profiling bundles. */
declare const __LUDIC_PROFILE_REACT__: boolean;
const enabled = typeof __LUDIC_PROFILE_REACT__ === 'undefined' || __LUDIC_PROFILE_REACT__;

export const ReactTrace = createContext<ProfilerOnRenderCallback | null>(null);

function Region({ id, element }: { id: string; element: ReactElement }) {
  const onRender = useContext(ReactTrace);
  return onRender ? createElement(Profiler, { id, onRender }, element) : element;
}

/** Use stable component names, never document contents. Nested measurements are inclusive. */
export function profileRegion(id: string, element: ReactElement) {
  return enabled ? createElement(Region, { id, element, key: element.key }) : element;
}
