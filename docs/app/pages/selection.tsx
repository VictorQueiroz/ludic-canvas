export function Selection() {
  return (
    <>
      <p className="eyebrow">TEXT / POINTER AND CLIPBOARD</p>
      <h1>Select the text you see.</h1>
      <p className="lead">
        Drag across canvas text. Double click a word, triple click a paragraph, or Shift click to extend. Ctrl/Cmd+A
        selects the focused canvas; Ctrl/Cmd+C copies. Try either independent root and paste below.
      </p>
      <div className="selection-examples">
        <section className="selection-example" data-island="">
          <canvas id="one" data-selection-demo="" aria-label="First selection example" />
        </section>
        <section className="selection-example" data-island="">
          <canvas id="two" data-selection-demo="" aria-label="Second selection example" />
        </section>
      </div>
      <label className="paste-target">
        Paste your selection
        <textarea aria-label="Paste target" />
      </label>
      <p>
        Plain Text is selectable by default. Set <code>userSelect="none"</code> to opt out,{' '}
        <code>userSelect="all"</code> for an atomic reference, or <code>userSelect="text"</code> to opt a control label
        in. Native fields retain their own editing selection. Touch long press selects a word and exposes draggable
        endpoints; physical phone behavior is not yet qualified.
      </p>
      <p>
        Selection follows the atlas renderer's current typography limits: horizontal left-to-right text, without complex
        shaping or bidi. Copy uses displayed uppercase text, omits rich-text delimiters and hidden truncation, preserves
        source whitespace across soft wraps, and inserts a newline between Text elements. Virtualized lists expose
        mounted text only. This browser adapter does not add native-host selection, HTML clipboard data, text
        drag-and-drop, a mobile system menu, or full Chromium parity.
      </p>
    </>
  );
}
