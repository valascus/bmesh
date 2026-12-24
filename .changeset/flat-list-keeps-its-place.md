---
"@bmesh/core": minor
"@bmesh/react": patch
---

What is on screen in a flat list keeps its place when rows come, go or move above it, as in lists with groups: with live patches and after a refresh. At the very top of the list a new row still shows. The view follows only a shift that more than half of the rows on screen have, so it does not go after a row that goes elsewhere by itself.

The patches of one push are shown in one step: many inserts, deletes and moves at once take less time, and subscribers hear of them once.

A list that is too long for the browser (more than 10,000,000 px) no longer skips some rows now and then while it is scrolled.
