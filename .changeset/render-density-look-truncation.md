---
"@bmesh/core": minor
"@bmesh/react": minor
"@bmesh/themes": minor
---

Runtime density and look (master plan §8.15, D-26). Core adds `densityOf(api)` (`setDensity`, `getDensity`, `subscribeDensity`, `setLook`, `getLook`, `subscribeLook`): `setDensity` goes through `api.setViewport({ rowHeight })`, so the anchor row is kept and nothing is fetched, and it works on a created or stopped api. React wires the controlled `density` and `look` options of `useGridApi` to it (the prop is the only writer; the setters return `validation` / `controlled-option` while controlled) and Root writes `data-look-banded`, `data-look-lines`, `--bmesh-row-height`, `--bmesh-header-height` and `--bmesh-group-row-height`.

Also in React: one delegated truncation tooltip on the Grid element (500 ms rest, only when `scrollWidth > clientWidth`, `aria-hidden`, hoverable, dismissed by Escape without clearing the range or moving focus), columns flagged `truncate` carry `data-bmesh-truncate`, an amount column's rendered width is floored at the autosize of its widest loaded value without changing `ViewState.widths`, row actions are revealed on `:hover`, `:focus-within` or an open menu and always on `(pointer: coarse)`, and a 500 ms long-press opens the context menu on coarse pointers.

Themes: banded rows and line styles follow the new Root data attributes (banded stripes are now off unless `look.banded` is set), plus the tokens `--bmesh-header-height`, `--bmesh-stale-opacity`, `--bmesh-row-changed-accent`, `--bmesh-row-banded-bg`, `--bmesh-editing-pending-color`, `--bmesh-editing-error-color` and `--bmesh-draft-band-bg`.
