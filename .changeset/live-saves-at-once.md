---
"@bmesh/core": minor
"@bmesh/editing": minor
---

Editing with `deferredLive()`: a cell that the user saves shows its value at once while the changes of others wait, and the echo of the save is not counted. A value patch can say so with `origin: "save"` (`PatchOrigin`): it is written at once, and an invalidate in the same frame does not drop it. In a grouped view a save costs its requests once, also when the server echoes it. An editing channel passes on the query of a push, and an empty push. A refresh after a list that could not be read does not end with the error of before any more.
