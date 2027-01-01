import { Code } from '../code.tsx';

export function FontCli() {
  return (
    <>
      <p>
        The installed package exposes <code>ludic-canvas fonts</code>. Node 24+ runs a bundled, offline WebAssembly
        compiler containing FreeType, Brotli and msdf-atlas-gen. TTF, OpenType CFF/OTF, WOFF and WOFF2 outline fonts are
        supported; collections and bitmap-only fonts are outside this release.
      </p>

      <h3>1. Create a configuration</h3>
      <Code lang="bash" title="Terminal">{`npx ludic-canvas fonts --init`}</Code>

      <p>
        Edit <code>ludic-canvas.fonts.json</code> and set your font paths. Every path is relative to this configuration
        file.
      </p>
      <Code lang="json" title="ludic-canvas.fonts.json">{`{
  "$schema": "https://libraries.ludic-canvas.victorqueiroz.dev/font-atlas.schema.json",
  "output": "public/fonts",
  "charset": "[0x20, 0x7E]",
  "fonts": [
    {
      "name": "interface",
      "source": "fonts/Interface.woff2",
      "size": 48,
      "distanceRange": 6,
      "characters": "áéíóúçãõ…"
    }
  ]
}`}</Code>

      <h3>2. Generate and register</h3>
      <Code lang="bash" title="Terminal">{`npx ludic-canvas fonts --config ludic-canvas.fonts.json`}</Code>

      <p>
        This creates <code>interface.png</code>, <code>interface.json</code> and <code>font-atlas-manifest.json</code>.
        The manifest stores content hashes for caching and uses relative output names. The font name{' '}
        <code>font-atlas-manifest</code> is reserved, including case variants, to prevent a filename collision. Register
        the generated files through the existing fonts option:
      </p>
      <Code>{`const ui = await createUI({
  canvas,
  fonts: [{ name: 'interface', atlas: '/fonts/interface.png', metrics: '/fonts/interface.json' }],
});`}</Code>

      <p>
        For deployments under a URL prefix, include your application's base path in those URLs. The source TTF/OTF/WOFF
        files are not needed by the browser.
      </p>

      <h3>3. Integrate with development and builds</h3>
      <Code lang="json" title="package.json">{`{
  "scripts": {
    "fonts:build": "ludic-canvas fonts --config ludic-canvas.fonts.json",
    "predev": "npm run fonts:build",
    "dev": "vite",
    "prebuild": "npm run fonts:build",
    "build": "vite build"
  }
}`}</Code>

      <p>
        Unchanged sources, configuration and compiler bytes reuse cached output. Modified or damaged PNG/JSON files are
        regenerated. <code>--force</code> always regenerates. A failure in any face leaves existing output files
        unchanged; successful generations replace the configured files but do not delete old fonts removed from
        configuration.
      </p>

      <h3>Configuration reference</h3>

      <p>
        <code>size</code> is atlas pixels per em (8–128, default 48), independent of runtime fontSize.{' '}
        <code>distanceRange</code> is the distance range in atlas pixels (1–32, default 6). <code>charset</code> uses
        msdf-atlas-gen expressions, such as <code>[0x20, 0x7E], [0xA0, 0xFF]</code>. A font-level charset overrides the
        configuration default. <code>characters</code> adds literal Unicode characters. Space and <code>?</code> are
        always included. Missing requested characters fail with their Unicode codepoints; runtime text outside the
        generated set uses the fallback.
      </p>

      <p>
        Variable fonts accept four-character axis tags: <code>{'"variations": { "wght": 600 }'}</code>. Unknown axes and
        values outside the font's axis range fail. Each face name must contain 1–64 ASCII letters, digits, hyphens or
        underscores and be unique ignoring case. The compiler supports at most 16,384 requested codepoints and an
        8192×8192 atlas; choose the character coverage your interface needs.
      </p>

      <p>
        The <a href="/font-atlas.schema.json">JSON schema</a> is also exported as{' '}
        <code>ludic-canvas/font-atlas.schema.json</code> for editors. <code>--help</code> and <code>--version</code>{' '}
        need no compilation. Node currently emits its standard WASI experimental-feature warning during generation; a
        successful command still exits with status 0.
      </p>
    </>
  );
}
