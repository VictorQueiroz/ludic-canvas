import { sections } from '../guide/index.ts';
import { Introduction } from '../guide/introduction.tsx';

export function Guide() {
  return (
    <>
      <Introduction />
      {sections.map(({ id, title, Body }) => (
        <section key={id} id={id}>
          <h2>{title}</h2>
          <Body />
        </section>
      ))}
    </>
  );
}
