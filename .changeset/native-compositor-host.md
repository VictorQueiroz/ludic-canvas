---
'ludic-canvas': minor
---

Support native hosts that draw with the C++ compositor on a thread of its own. `createNativeUI` uses it where the host's bridge has `compositorVersion` 1: the window then scrolls regions by itself, and text fields move together with the picture. The host that draws with Skia stays the default and works as before.
