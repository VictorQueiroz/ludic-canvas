import { Code } from '../code.tsx';

export function Primitives() {
  return (
    <>
      <p>
        <code>View</code> lays out and paints panels, gradients, borders, glows and fill meters. <code>Text</code>{' '}
        measures and draws MSDF glyphs. <code>Image</code> loads raster images or rasterizes SVGs with
        cover/contain/fill fitting. <code>Line</code> draws solid or marching dashed connections.
      </p>
      <Code>{`<View style={{ flexDirection: 'row', gap: 16, padding: 20 }}>
  <Image src="portrait" style={{ width: 72, height: 72, borderRadius: 12 }} />
  <View style={{ flex: 1, gap: 8 }}>
    <Text style={{ fontSize: 24 }}>Pilot</Text>
    <View fill={0.7} fillColor="#72dfbb" transition={200}
      style={{ height: 8, background: '#243247', borderRadius: 4 }} />
  </View>
</View>`}</Code>
      <p>
        For a known amount of work, give <code>progressBar</code> or <code>progressRing</code> a fraction between 0 and
        1. The two indicators track their own values and share the <code>transition.progress</code> setting. Without a
        transition, changes take 200 ms. Use <code>{'transition={0}'}</code> for immediate updates.
      </p>
      <Code>{`<View progressBar={{ value: 0.7 }} style={{ width: 160, height: 6, background: '#243247' }} />
<View progressRing={{ width: 3 }} style={{ width: 32, height: 32 }} />`}</Code>
      <p>
        Omitting the value shows ongoing work. The bar sweeps every four seconds or pulses in place under reduced
        motion. The ring turns in place every 900 ms, including under reduced motion. An animation scale of zero stops
        both. These indicators draw on the root frame clock; manual loops must keep calling <code>frame()</code>. Supply
        a separate text label or announcement for the progress state.
      </p>
      <p>
        Browser renderers shade each arc as one shape. Native draw version 2 hosts can advertise{' '}
        <code>arcVersion: 1</code> to stroke arcs directly after layer transforms. On a Ring with zero shape header,
        fields 12 and 13 then specify start and positive clockwise sweep in degrees; zero sweep keeps the ordinary ring.
        Portable renderers without <code>arc</code> receive standard ring and rectangle commands. Partial arcs use
        disjoint scanlines, with coarser sampling above 254 device pixels to bound work.
      </p>
      <p>
        Use ordinary React components and hooks to compose buttons, panels and screens. Host refs expose internal nodes
        and are not part of the supported public API. Plain strings belong inside <code>Text</code>. Images are
        referenced through their <code>src</code> property.
      </p>
    </>
  );
}
