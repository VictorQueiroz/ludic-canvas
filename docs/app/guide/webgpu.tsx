import { Code } from '../code.tsx';

export function Webgpu() {
  return (
    <>
      <Code title="Dedicated WebGPU canvas">{`const ui = await createUI({
  canvas,
  renderer: 'webgpu',
  scrollMode: 'canvas',
  onContextLost: () => showRestartPrompt(),
});`}</Code>
      <p>
        Use a secure context with an available WebGPU adapter. The root requests a dedicated device, loads its shader on
        demand and uses the preferred canvas format. Each instance carries a single primitive; changes of clip and image
        share a vertex upload within a batch. Adapters with <code>shader-f16</code> interpolate colors at half
        precision. Positions and distance fields remain full precision.
      </p>
      <p>
        This opt-in renderer uses canvas scrolling, not native scroll tiles. Do not provide a shared WebGL context or
        force native scrolling. To choose at runtime, pair <code>renderer: 'auto'</code> with{' '}
        <code>scrollMode: 'canvas'</code> on a dedicated surface. The renderer attempts WebGPU first, then WebGL 2 and
        WebGL 1 if the adapter is unavailable, blocked by policy, or no WebGPU context is available. Device allocation
        and pipeline errors propagate. Inspect <code>ui.rendererInfo</code> for the backend, detected features and
        skipped candidates. Shared WebGL contexts and native scrolling never request a device. If initialization fails,
        use a fresh canvas to retry with WebGL: a canvas cannot switch context type. Device loss suspends drawing and
        input. Destroy and recreate the root; automatic context restoration is WebGL-only.
      </p>
    </>
  );
}
