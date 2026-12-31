---
'ludic-canvas': patch
---

Check module exports and native messages at their boundaries. A layout or engine module with a missing or mismatched export is rejected when it loads, and a failed copy, list focus or scroll animation is reported instead of being dropped.
