---
"@bmesh/react": patch
---

A composition (Japanese, Chinese, Korean and other input methods) in a cell goes on when its row is scrolled out of sight and back, and an open native select stays open. The focused row that is kept outside the window now stands in the document in the order of the list. Its element no longer moves there, so the browser never takes the focus from it, and a screen reader meets it in its place.

**For tests of an app:** after a scroll down, the first row in the document can be the focused one, which is out of sight. It was the last one before.
