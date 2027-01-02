---
'ludic-canvas': minor
---

With the `compositor` option, `scrollMode: 'auto'` and `'native'` now let the browser scroll regions over tiles that the worker draws, also while the page is busy. Text fields scroll with them. `'native'` was refused before, and `'auto'` meant canvas scrolling. Without `scrollMode`, regions still scroll in the canvas. Tiles use the whole `nativeScrollBudgetBytes`, most of it in the direction of the scroll, and several regions share it; where none is ready yet, the background of the region shows.
