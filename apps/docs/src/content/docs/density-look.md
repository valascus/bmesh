---
title: Density, look and truncation
summary: Runtime density and look options, the truncation tooltip, the money width floor and row actions on touch screens.
group: features
order: 4
---

## Density

Density is the row height (and header and group-row height) of a grid. It changes at runtime
without a fetch and without losing your place: the anchor row stays where it is. Presets are app
data; the library has none.

```tsx
const api = useGridApi({
  adapter,
  getRowId,
  density: { rowHeight: 28, headerHeight: 32 }, // controlled by the prop
});
```

The values are of the types `Density` and `LookOptions` of `@bmesh/react`.

`density` and `look` are controlled options (see [Composition](../composition/)): the prop is the
only writer. Change the value and the grid applies it in place, with the same api and 0 requests;
an equal object recreated on every render does nothing. Leave the option `undefined` to drive it
from the api instead:

```ts
import { densityOf } from "@bmesh/core";

const density = densityOf(api);
density.setDensity({ rowHeight: 36 }); // headerHeight defaults to 32 under 36, else 36
density.getDensity(); // { rowHeight, headerHeight, groupRowHeight, explicit }
const off = density.subscribeDensity((d) => console.log(d.rowHeight));
```

While the prop controls the option, `setDensity` and `setLook` return
`{ ok: false, error: { kind: "validation", code: "controlled-option" } }`.

`setDensity({ rowHeight, headerHeight?, groupRowHeight? })` goes through
`api.setViewport({ rowHeight })`, so the Virtualizer recomputes once, keeps the anchor row and
never reaches the adapter. It also works on a created or stopped api (0 requests; `start()` then
issues one fetch). Once a density is set, Root writes `--bmesh-row-height`,
`--bmesh-header-height` and `--bmesh-group-row-height` and the `data-density` attribute; until
then the theme's own row height stays in force.

The `@bmesh/core` surface is `densityOf`, `createDensityHost`, `defaultHeaderHeight` and the types
`DensityHost`, `DensityValue`, `ResolvedDensity`, `DensityOption`, `LookValue` and `LookLines`.

## Look

```ts
density.setLook({ banded: false, lines: "horizontal" }); // or the `look` option of useGridApi
density.getLook(); // { banded, lines }
```

`banded` stripes alternate rows (by absolute row index, so the stripe is stable while scrolling).
`lines` is `"all"` (row borders and column dividers), `"horizontal"` (row borders only) or `"none"`. In the
last two the pinned columns keep a line at their edge, because the text of other columns goes on under them.
The default is `{ banded: true, lines: "all" }`, the look of the themes as they are; `setLook` changes only
what it names. Root carries `data-look-banded` and `data-look-lines` from the first frame on; the themes style them
(`--bmesh-row-banded-bg`, `--bmesh-row-border-color`, `--bmesh-column-divider-color`). Look options
are view-only and never reach the adapter.

The [theming page](../theming/) lists every token. New theme tokens: `--bmesh-header-height`, `--bmesh-stale-color` (text of rows and totals of the previous query; default between the muted and the text color),
`--bmesh-row-changed-accent`, `--bmesh-row-banded-bg`, `--bmesh-editing-pending-color`,
`--bmesh-editing-error-color` and `--bmesh-draft-band-bg`.

## Truncation tooltip

A column flagged `truncate: true` ellipsises its text. One delegated tooltip on the Grid element
shows the full value, formatted as the cell is (`getFormattedCellValue`), when the cell is actually
cut (`scrollWidth > clientWidth`):

- it opens 500 ms after the pointer or keyboard focus rests on the cell;
- it is `aria-hidden` (the cell text is already complete in the DOM) and stays open while you hover
  it (WCAG 1.4.13);
- Escape closes it and nothing else: the range is not cleared and focus does not move;
- it renders inside Root (or in `portalContainer`), so it inherits the theme.

## Money width floor

An amount (`currency`) column is never truncated. Its minimum width is the autosize of its widest
loaded value. The floor applies wherever a width arrives: a resize, `applyViewState`, a view token,
a link, or a later block that brings a wider value. The rendered width then grows for the session;
`ViewState.widths` is not changed and no `columnsChange` is emitted, so a saved view keeps the
width the user chose.

## Row actions and touch screens

The actions column is always in the DOM. It is revealed on row `:hover`, `:focus-within` or while
one of its menus is open, and it is always visible on `(pointer: coarse)` devices. On a coarse
pointer, a 500 ms long-press on a row opens the context menu, exactly like a right-click, and the
click that ends the press is ignored.

## Changing the font of cells

You can change the font of cells from your own CSS: for a whole column, for odd or even rows, or for a
state such as selected, focused, hovered, open or highlighted rows. Text that no longer fits stays
clipped.

Avoid making the text of single rows or cells larger in other ways, for example with `:nth-child` or a
class you add to a row element yourself. The grid does not see such a rule, and long text can then run
into the next column. Use the row options `rowClassName`,
`rowClassRules` and `rowStyle`, or `api.highlight`, for single rows.
