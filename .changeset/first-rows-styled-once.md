---
"@bmesh/react": patch
---

The first rows appear a little sooner: what decides whether a text needs a clip is read before the rows arrive, so the browser styles them once and no cell is written twice.
