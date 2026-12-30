---
'ludic-canvas': patch
---

Settle scroll commands from synchronous subscribers before paint, even without a React commit. Bound layout and notification work separately so a final stable snapshot can complete the frame.
