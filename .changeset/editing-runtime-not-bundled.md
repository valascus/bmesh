---
"@bmesh/core": minor
"@bmesh/react": patch
---

A grid without an editor no longer bundles the editing runtime: about 0.7 KB gzip less for every app that renders `<BMesh>`. Nothing changes in how you set up a grid or attach an `EditController`.

New in core: `attachedEditSeamsOf(api)` returns the edit seams that `editSeamsOf(api)` made, or `undefined`, and never makes them.
