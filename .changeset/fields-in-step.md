---
'ludic-canvas': minor
---

With the `compositor` option, panels and scroll regions that contain text fields now keep moving while the page is busy. The canvas draws the fields, so the worker moves them with the pixels around them. Typing, composition, the clipboard and focus continue during the motion.
