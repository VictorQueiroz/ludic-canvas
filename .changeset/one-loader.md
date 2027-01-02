---
'ludic-canvas': patch
---

Load every WebAssembly module through one loader. The page and the compositor's worker download slightly less JavaScript, because the page no longer carries system calls that the layout module never made.
