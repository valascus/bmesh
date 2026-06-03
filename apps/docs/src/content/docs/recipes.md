---
title: Recipes
summary: Task-oriented snippets for common grid configurations.
group: reference
order: 81
---

## Pin a summary row to the top

Pass `pinnedTop` to `useGridApi` with the rows you want sticky above the body.

## Add expandable detail rows

Enable detail rows on `useGridApi` and pass a `renderDetail` slot to `<HBFSGrid>` to render
expandable content beneath each parent row.

## Share grid state in a URL

Use the URL-state helper from `@hbfs-grid/react` to read and write the serialized grid state in the
URL hash, so sort, filter, and pagination survive a reload or a shared link.

## Export the current result set

Copy CSV/TSV from the selection or export the filtered result set to Excel with
`@hbfs-grid/export-excel`. See [Export and print](./export-print).
