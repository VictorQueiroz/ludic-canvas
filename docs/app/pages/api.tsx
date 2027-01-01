import { Code } from '../code.tsx';
import type { Entry } from '../reference.ts';
import { version } from '../version.ts';

export function Api({ entries }: { entries: readonly Entry[] }) {
  return (
    <>
      <p className="eyebrow">REFERENCE / GENERATED FROM TYPESCRIPT</p>
      <h1>The public API.</h1>
      <p className="lead">Exact signatures, types and property documentation for version {version}.</p>
      <p>
        Generated from package declarations. Optional properties use <code>?</code>. Dimensions use CSS pixels unless
        stated otherwise. Import these symbols from <code>ludic-canvas</code> unless otherwise noted. ReactNode and
        ComponentType refer to the standard React types. FontName is a string identifying one of your registered faces.
        Internal renderer, layout and GPU classes are intentionally private.
      </p>
      {entries.map(({ name, declaration, core }) => (
        <section key={name} id={name} className="api-entry">
          <h2>
            {name}
            <a className="anchor" href={`#${name}`} aria-label={`Link to ${name}`}>
              #
            </a>
          </h2>
          {core && (
            <p>
              Import from <code>ludic-canvas/core</code>.
            </p>
          )}
          <Code lang="typescript" title={name} id={`code-api-${name}`}>
            {declaration}
          </Code>
        </section>
      ))}
    </>
  );
}
