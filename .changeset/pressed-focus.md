---
'ludic-canvas': patch
---

Return focus to the button that opened a dialog when VoiceOver pressed it in Safari. VoiceOver focuses a button and then clicks the mouse on it, so the click moved focus to the canvas, and closing the dialog left the reader's place behind. Clicking a button that did not have focus still returns focus to the canvas.
