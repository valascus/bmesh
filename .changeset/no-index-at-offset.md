---
"@bmesh/core": minor
---

`RenderRowMetrics` no longer has `indexAtOffset`: nothing used it. The offsets and heights are still there; `createVirtualizer` answers which row is at an offset.
