---
"@bmesh/core": minor
"@bmesh/editing": minor
---

Row mode: the lines of a form in a grid, edited as a whole. `connectRows` shows the rows of a `DraftSource` (the
app writes one for its form library), and the session of `createRowSession` opens, checks, commits and cancels
them, adds, duplicates and removes within the limits of the form, and takes a paste or a CSV file (`csvToPaste`).
`columnErrors` gives the checks of the columns to the rules of the form. `checkDraftSource` of
`@bmesh/editing/testing` tests a source. `DraftSource` has an optional `batch`, and its rules are written down.
