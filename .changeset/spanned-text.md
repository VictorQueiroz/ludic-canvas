---
'ludic-canvas': minor
---

Add `spans` to atlas `Text`. A span restyles a range of the text with its own color, face, size, spacing, weight, decoration or background, while the whole paragraph shares one set of line breaks, one baseline and one selection.

`textWrap: 'normal'` now breaks around em dashes and after en dashes. It no longer breaks after a hyphen that starts a word or comes before a digit, so options and negative numbers stay whole.
