---
"@bmesh/core": patch
"@bmesh/react": patch
---

Vertical scrolling does less per frame: a scroll inside loaded rows plans no request, and rows that stay on screen are not looked at again. Component cells in grouped views read their row in one step.
