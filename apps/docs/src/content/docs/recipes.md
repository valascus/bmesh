---
title: Recipes
summary: Task-oriented snippets for common grid configurations.
group: reference
order: 81
---

## Pin a summary row to the top

Pass `pinnedTop` to `useGridApi` with the rows you want sticky above the body, `pinnedBottom` for those below.
Both follow a new value, without a request; an array of the same rows as before changes nothing. The pinned rows
of the adapter stay next to the body, and yours stand around them.

## Add expandable detail rows

Enable detail rows on `useGridApi` and pass a `renderDetail` slot to `<BMesh>` to render
expandable content beneath each parent row.

## Share grid state in a URL

Use the URL-state helper from `@bmesh/react` to read and write the serialized grid state in the
URL hash, so sort, filters, grouping and column layout survive a reload or a shared link.

## Export the current result set

Copy CSV/TSV from the selection or export the filtered result set to Excel with
`@bmesh/export-excel`. See [Export and print](../export-print/).

## Keep a full page fast

These cost a page more than the options of the grid do:

- **State that arrives with the first commit, in the component that owns the grids.** A `ref={setElement}` or a
  height that a `ResizeObserver` reports renders every grid, toolbar and header menu again before the first rows.
  Make a `portalContainer` before the first render ([how](/bmesh/composition/)), and measure in the component that
  needs the number.
- **A menu or a dialog that is mounted closed, many times over.** A closed menu of a component library still sets up
  its state, its listeners and its button: in a header with two for each column that was the largest step of opening
  the page. The column menus, the filter control and `BMeshToolbarPopover` render only their button until its first
  press. Use `BMeshToolbarPopover` for dialogs of your own beside them; its children can be a function that gets a
  way to close it. In cells, render a button, and one menu for the whole grid.
- **Grids for lists that are not on screen.** `enabled: false` asks for nothing and renders nothing, but the grid is
  made, with its columns and its view. Where lists do not depend on each other, call `useGridApi` in the component
  that shows the list, and mount that when the list is first opened. Where a page links lists or saves one view for
  all of them, as the page Items does, making them all at once is the simpler choice.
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
