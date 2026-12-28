---
"@bmesh/core": patch
---

In a list with groups the view no longer jumps after the first row on screen when that row goes elsewhere by itself: to another place in its group, into another group, or with its group to another place in the list. The first row on screen that did not go keeps its place, as in a flat list. Opening and closing groups, refreshes and new rows keep their place as before.
