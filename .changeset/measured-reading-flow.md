---
'ludic-canvas': minor
---

Add VirtualFlow and createVirtualFlowHandle for vertical reading lists with Yoga-measured rows, stable-key anchoring and measured jumps. VirtualList remains a fixed-height listbox. Automatic reveals preserve a viewport covered by a tall row, respect live native offsets and yield to later pixel commands. Dragging stays aligned when the collection shrinks.
