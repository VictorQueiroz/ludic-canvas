import { Code } from '../code.tsx';

export function TextEntry() {
  return (
    <>
      <p>
        <code>TextInput</code> and <code>TextArea</code> are drawn on the canvas: box, text, placeholder, caret and
        selection. One invisible input per root receives the typing for whichever field has the focus, so the platform
        supplies its keyboard, input methods, clipboard, autocorrection and undo. Field text uses the browser's fonts
        instead of the canvas atlas, so it handles any script, right-to-left text and emoji.
      </p>
      <p>
        With a mouse, a click places the caret, a drag selects, and a double or triple click selects a word or a line.
        On a touch screen, a tap opens the keyboard, and a drag that starts on an unfocused field still scrolls the
        region around it. Once a field has the focus, touches go to the platform's own selection handles and paste menu.
      </p>
      <Code title="Controlled fields">{`const [name, setName] = useState('');
const [notes, setNotes] = useState('');

<TextInput label="Player name" value={name} onValueChange={setName}
  placeholder="Enter your name" maxLength={40}
  style={{ width: 280, height: 44, background: '#243247' }}
  textStyle={{ fontFamily: 'system-ui', fontSize: 16, color: '#edf2ff' }} />
<TextArea label="Notes" value={notes} onValueChange={setNotes}
  style={{ width: 280, height: 120, background: '#243247' }} />`}</Code>
      <p>
        Update the string synchronously from <code>onValueChange</code>; debounce persistence or expensive derived work
        separately. Unaccepted edits revert to the controlled value. Passing back what was typed keeps the selection and
        the undo history. During IME composition, drafts are reported and shown underlined. An external value that
        differs from the live draft waits until composition ends and then wins. Do not transform composing text.{' '}
        <code>onSubmit</code> requests single-line Enter submission outside composition; Enter inserts a newline in
        TextArea.
      </p>

      <p>
        Fields share this root's Tab order, controller focus, modal trapping/restoration and focus-driven scroll reveal.
        Editing keys stay with the field; Tab and non-composing Escape participate in UI focus/dialog behavior. Global
        game capture listeners must respect UI focus. Undo covers the field that was typed in last: moving to another
        field and typing there starts a new history. Screen readers find only the focused field, by its label.
      </p>

      <p>
        <strong>Keyboard overlap.</strong> Use <code>useKeyboardInset()</code> inside the root, or subscribe to{' '}
        <code>root.keyboard</code> and read <code>root.keyboard?.inset()</code>. This estimates how many CSS pixels at
        the bottom of this canvas a shrinking visual viewport covers. Focused editors scroll into view within their
        available scroll range. Layout-resizing keyboards, zoomed pages and small viewport changes return zero; this is
        not a keyboard visibility signal.
      </p>

      <p>
        Use a nonzero Yoga box. Defaults are 100% width and heights of 44/120 pixels. <code>style</code> lays out and
        decorates the field; <code>textStyle.padding</code> sets the space around its text (default 10 pixels), which
        Yoga padding does not. Font size, tracking and line height follow root text scaling. Supply CSS/FontFace fonts
        through your application; registering an atlas does not register a browser font. Browser fonts in fields do not
        add shaping or bidi to canvas Text.
      </p>

      <p>
        A <code>ref</code> exposes <code>focus()</code>, <code>blur()</code> and <code>select()</code> after the first
        painted frame. Focus/select return false when unavailable or outside the active modal. <code>ui.focus(id)</code>{' '}
        also supports fields. Phones open their keyboard only for a focus that a tap or key caused.
      </p>

      <p>
        <strong>Layering.</strong> A field is one picture inside its box, drawn again only when it looks different. It
        takes part in clipping, opacity, transforms, stacking and canvas screenshots like an image. Its memory is the
        box's size in device pixels, up to 4096 on a side. Rich text and boxes that grow with their text are
        unsupported. Mixed left-to-right and right-to-left text is drawn correctly, but the caret inside the run that
        goes the other way is placed as if it did not. A custom <code>accessibilityContainer</code> must have the
        canvas's origin and dimensions, or the system shows its candidate window and handles in the wrong place.
      </p>

      <p>
        <strong>Choosing from a list.</strong> <code>Select</code> works the same way: you draw the closed control, and
        a press opens the platform's picker, which is a menu on a desktop and a wheel or sheet on a phone. Pass{' '}
        <code>options</code>, <code>value</code> and <code>onValueChange</code>, and render the chosen option as its
        content. The open list is the platform's, so it does not take your styles. Safari cannot open a picker when
        asked. There, an invisible <code>&lt;select&gt;</code> lies over each control and takes the press. The native
        macOS host has no picker yet, and a press chooses the next option.
      </p>

      <p>
        The <a href="/components/">catalogue's Edit profile dialog</a> demonstrates both fields in two independent
        roots. See{' '}
        <a href="https://github.com/VictorQueiroz/ludic-canvas/blob/main/docs/NATIVE_EDITING.md">
          the editing contract and qualification record
        </a>
        . Synthetic composition and mobile emulation do not establish real IME, phone-keyboard or screen-reader
        qualification.
      </p>
    </>
  );
}
