---
"@bmesh/core": patch
"@bmesh/react": patch
"@bmesh/base-ui": patch
"@bmesh/editing": patch
---

A grid in a shadow root, open or closed, works with the keyboard and the mouse as in a page. The arrows and the other keys moved the focus nowhere; right to left was not seen from outside of the root; Tab from an editor opened no next one; a drag selected one cell; a focus that was lost with its row, or after a confirm dialog, did not come back.
