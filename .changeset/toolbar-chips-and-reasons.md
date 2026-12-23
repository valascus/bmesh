---
"@bmesh/base-ui": minor
"@bmesh/core": minor
"@bmesh/react": minor
---

`BMeshToolbarColumnFilter` is a chip for the values of one column, such as a status. `BMeshToolbarClearFilters` is "Clear filters" without the Filters part, and `BMeshToolbarPopover` is the button with its dialog that the parts use, for a chip of the app.

`BulkAction.disabled` can return `{ disabled, reason }` (`DisabledState`). The button then says why: it stays focusable, with the reason as its description and tooltip. A boolean works as before.
