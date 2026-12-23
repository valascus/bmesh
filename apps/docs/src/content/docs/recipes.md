---
title: Recipes
summary: Task-oriented snippets for common grid configurations.
group: reference
order: 81
---

## Pin a summary row to the top

Pass `pinnedTop` to `useGridApi` with the rows you want sticky above the body.

## Add expandable detail rows

Enable detail rows on `useGridApi` and pass a `renderDetail` slot to `<BMesh>` to render
expandable content beneath each parent row.

## Share grid state in a URL

Use the URL-state helper from `@bmesh/react` to read and write the serialized grid state in the
URL hash, so sort, filter, and pagination survive a reload or a shared link.

## Export the current result set

Copy CSV/TSV from the selection or export the filtered result set to Excel with
`@bmesh/export-excel`. See [Export and print](./export-print).

## Keep a full page fast

These cost a page more than the options of the grid do:

- **State that arrives with the first commit, in the component that owns the grids.** A `ref={setElement}` or a
  height that a `ResizeObserver` reports renders every grid, toolbar and header menu again before the first rows.
  Make a `portalContainer` before the first render ([how](/bmesh/composition/)), and measure in the component that
  needs the number.
- **The selection in the root of the page.** Read it in a component of its own, such as the bulk bar: a tick then
  renders the bar and not the page.
- **`:has()` on a grid or a row, in your own CSS.** With every row that a scroll brings, the browser asks it again
  for all of them. Put it on a cell, or write an attribute.
- **CSS custom properties that change while the user scrolls.** They are inherited, so everything below is styled
  again in each frame.
- **`api.subscribe` for something that a scroll does not change.** It is called in every scroll frame.
  `useGridSelector` is not.

Pinned columns cost the browser a layer per row and side while the grid can scroll sideways, and none when all
columns fit (in browsers with `scroll-state()` container queries). On wide screens, a list whose columns fit scrolls
cheaper than one that is a little too wide.
