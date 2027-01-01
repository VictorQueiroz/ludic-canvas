---
'ludic-canvas': patch
---

`layout.wasm` no longer contains text formatting code or imports WASI functions. It is 5 KB smaller and is now rebuilt and compared in CI.
