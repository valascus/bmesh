---
"@bmesh/core": minor
"@bmesh/editing": patch
---

`EditController` has no `bind` any more, and the type `EditorBinding` is gone: the grid never called it. An editor gets its value and its callbacks from the session (`getView()`, `setDraft()`, `commit()`, `cancel()`) or from `renderEditor`.
