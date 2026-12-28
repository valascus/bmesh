---
"@bmesh/themes": minor
"@bmesh/base-ui": patch
---

The themes paint the parts of `@bmesh/base-ui` that were bare: the confirm dialog (a surface, a backdrop, and
"yes" with the tone of the action), the bulk bar and the select-all banner as one line, the filter chips, the
filter popover and its button, and the export menu. The rules have no specificity, so a class of yours wins.
Without `@bmesh/themes` nothing changes.

- New tokens: `--bmesh-dialog-backdrop`, `--bmesh-dialog-shadow` and `--bmesh-color-scheme`.
- With `tokens.css` alone the dialog, the filter popover and the export menu have the system colours, as the
  column menu had.
- The filter button of a column has the attribute `data-bmesh-column-filter-trigger`.
- "Clear filters" of a grid without a match has the look of the other buttons.
