---
"@bmesh/adapter-kit": patch
---

The message that a server sends with an error is cut to its first line and 300 characters, so that a stack trace no longer fills the banner of the grid. The whole answer is the `cause` of the error.
