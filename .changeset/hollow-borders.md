---
'ludic-canvas': patch
---

Draw large borders without shading their empty middle. A border around a big panel used to cost the GPU as much as filling the panel. Borders on whole pixels look the same; antialiasing at fractional positions can change by about 1%. This applies to the WebGL renderer.
