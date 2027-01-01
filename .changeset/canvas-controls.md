---
'ludic-canvas': minor
---

Controls no longer have invisible DOM buttons. The canvas itself takes the page's focus as one Tab stop, and Tab moves through its painted controls inside it. Scrolling, resizing and mounting no longer create or move elements, which took most of their script time.

**Screen readers can no longer see controls, groups or announced text in a browser.** Accessibility support will be designed again separately. The native host keeps its accessibility tree.

Tests that looked up those buttons can ask the canvas instead: dispatch a `ludic-controls` event whose `detail` is an empty array, and it is filled with each painted control's role, label, state and box. Links still navigate, also with modifier keys and the middle button, but have no context menu or address preview.
