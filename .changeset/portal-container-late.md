---
"@bmesh/react": patch
---

In development the grid warns (`portal-container-late`) when `portalContainer` is `null` in the first render and comes with the second one: with `ref={setContainer}` the whole page renders twice before its first rows. Make the element before the first render; the docs of `portalContainer` show how.
