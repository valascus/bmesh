---
"@bmesh/base-ui": patch
---

The focus no longer falls to the page when the bulk bar goes away, after its Clear button or after an action that clears the selection: it goes to the active cell of the grid. While a bulk action runs, its button is `aria-disabled` instead of `disabled`, and keeps the focus.
