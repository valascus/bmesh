---
"@bmesh/base-ui": patch
"@bmesh/editing": minor
"@bmesh/react": minor
"@bmesh/core": minor
---

Create items. `@bmesh/editing` gains `createDraftSession`, and `@bmesh/editing/react` gains `useDraftSession` and `DraftBand`: new items in rows between the header and the list, typed or pasted from a sheet, and saved together. One invalid item sends nothing, and the focus goes to its first error. What the server refuses stays with its errors. A request without an answer is given up after `createTimeout` (30 seconds); its items stay, say that they may have been created, and leave when the answer comes after all. A required column that the view hides shows while there are items. Text that is not a valid value stays in its field, also after a paste. The drafts, their text and a request on its way belong to the draft store, so they outlive the grid.

`@bmesh/core` gains the option `keepOnTop()`: `api.keepOnTop(rows)` shows created rows above the list until the next sort, filter, search, params, `groupBy` or refresh. They are ordinary rows, each shows once, and live changes and deletes of them are applied. A grid without the option does not grow.

Column chooser and column menu say "(shown while you create items)" for a column that new items need (`ColumnEntry.shownForItems`).

`@bmesh/react` gains `useColumnLayout`. The empty elements `[data-bmesh-band]` of the body are gone. `draftStore.isEmpty` is true for a draft that has only what it was added with, and `draftStore.removeAll(ids)` removes several in one step.
