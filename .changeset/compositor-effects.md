---
'ludic-canvas': minor
---

The C++ compositor draws `backdropBlur` and `innerGlow`, in browsers with `createUI({ compositor: true })` and in native hosts that use it. Before, it left them out with a warning.
