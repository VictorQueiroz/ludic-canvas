import { useId } from 'react';
import { highlight, languages, type Language } from './highlight.ts';

interface CodeProps {
  children: string;
  lang?: Language;
  /** Names the example. Without one the caption is its language. */
  title?: string;
  /** A fixed anchor. By default the example gets one of its own. */
  id?: string;
}
/** An example with its caption and copy control. The control appears once a script can serve it. */
export function Code({ children, lang = 'tsx', title, id }: CodeProps) {
  const own = useId();
  const target = id ?? `code-${own}`;
  const name = title ?? languages[lang];
  const { tokens, bg, fg } = highlight(children.trim(), lang);
  return (
    <figure className="code-block" data-language={lang}>
      <figcaption>
        <span id={`${target}-caption`} className="code-title">
          {name}
        </span>
        <span className="code-actions">
          {title && <span className="code-language">{languages[lang]}</span>}
          <button type="button" data-copy-code="" aria-controls={target} aria-label={`Copy ${name} code`} hidden>
            Copy
          </button>
        </span>
      </figcaption>
      <pre
        id={target}
        aria-labelledby={`${target}-caption`}
        className="shiki"
        style={{ backgroundColor: bg, color: fg }}
        tabIndex={0}
      >
        <code>
          {tokens.map((line, row) => (
            <span key={row} className="line">
              {line.map((token) => (
                <span key={token.offset} style={{ color: token.color }}>
                  {token.content}
                </span>
              ))}
              {row < tokens.length - 1 && '\n'}
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}
