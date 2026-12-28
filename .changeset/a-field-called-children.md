---
"@bmesh/core": patch
---

A grid grouped by a field whose name starts with `children:` shows its rows. They stayed placeholders, also after they had been read. Every grid is smaller too: about 1.5 KB gzip less for a grid with rows in memory, 1.3 KB for one on a server.
