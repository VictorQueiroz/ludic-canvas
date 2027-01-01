// Chromium. RGB target counts in renderedColors use ±3, not a whole-frame
// allowance. The separate WebGPU precision comparison allows one channel step.
const root = {
  local: { spec: 'webgpu.spec.ts', maxChannelDelta: 3 },
  worker: { unsupported: 'createUI requires DOM input, editors and accessibility on the main thread' },
};
const compositorOnly = { unsupported: 'The Canvas2D motion compositor does not render UI trees' };
const ui = { webgl1: root, webgl2: root, webgpu: root, canvas2d: { local: compositorOnly, worker: compositorOnly } };
const motion = { spec: 'motion.spec.ts', maxChannelDelta: 0 };
export const matrix = {
  text: ui,
  clipping: ui,
  scrolling: ui,
  'live resources': ui,
  recovery: { ...ui, canvas2d: { local: motion, worker: motion } },
};
