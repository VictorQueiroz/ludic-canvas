---
'ludic-canvas': minor
---

`TextInput` and `TextArea` are drawn on the canvas, with their text, placeholder, caret and selection. Before, each field had a DOM element above the canvas that drew them. Fields now clip, fade, move and stack like everything else, show up in canvas captures, and mounting one creates no element. One invisible input per root, made when a field is first focused, receives the typing, so the platform's keyboard, input methods, clipboard and undo still work.

Undo covers the field that was typed in last; typing in another field starts a new history. `error` no longer reaches screen readers in a browser. Tests that looked up a field's element can dispatch `ludic-controls` to the canvas, which now also tells each field's `value`, `readOnly`, `selection` and `scroll`.
