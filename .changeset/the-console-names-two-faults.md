---
"@bmesh/core": patch
"@bmesh/react": patch
---

In development the console names an adapter that is new on every render, and a grid that has had no height or width for a second. Nothing of it is in a production build.

All warnings of development of `@bmesh/core` and `@bmesh/react` now also arrive in a dev server that defines no `process`, as that of Vite. Before, none of them did.
