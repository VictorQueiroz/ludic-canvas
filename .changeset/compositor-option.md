---
'ludic-canvas': minor
---

Add an experimental `compositor` option to `createUI`. It draws in a worker, where layers that animate opacity, position, scale or rotation keep moving while the page is busy. It is off by default. A worker that fails is replaced once, and then the page draws. `rendererInfo` reports whether it runs, and why if it does not. Backdrop blur and inner glow are not drawn there yet.
