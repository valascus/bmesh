---
"@bmesh/themes": minor
"@bmesh/base-ui": patch
---

The themes paint the parts of `@bmesh/base-ui` that were bare: the confirm dialog (a surface, a backdrop, and
"yes" with the tone of the action), the bulk bar and the select-all banner as one line, the filter chips, the
filter popover and its button, and the export menu. The rules have no specificity, so a class of yours wins.
Without `@bmesh/themes` nothing changes.

- New tokens: `--bmesh-dialog-backdrop`, `--bmesh-dialog-shadow` and `--bmesh-color-scheme`.
- The dialog, the popover and the menus open in `<body>`: put `data-bmesh-theme` on `<html>` for the colours of
  the theme there. With `tokens.css` alone they have the system colours, as the column menu had.
- The filter button of a column has the attribute `data-bmesh-column-filter-trigger`.
