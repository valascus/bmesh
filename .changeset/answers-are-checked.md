---
"@bmesh/core": patch
"@bmesh/editing": patch
---

Each answer of an adapter is checked when it arrives. No result, a wrong or missing `kind`, no `rows` or `groups`, groups of another field, an id that is no text or is empty, or one id twice in one list is an error that says what was expected and can be retried. Before, the grid stayed `loading` for ever, or one row never loaded. Nothing more is asked for because of such an answer. A row that moved between two pages is still fine. A grid with an edit session shows the same errors.

`getRowId` has to give a text: for ids that are numbers, `String(row.id)`.

An adapter that throws or rejects gives an error of the kind `unknown`, with what was thrown as its `cause`, and no longer `network`. Return `err(gridError("network", …))` when you know that it was the network.
