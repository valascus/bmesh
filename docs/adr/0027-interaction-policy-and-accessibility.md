# Interaction policy and accessibility contract

Status: Accepted (2026-12-21). Source: the master plan D-22, D-35, §7.7, §8.17, §8.20, INV-12, INV-18, R-NFR-02 stream (c).

## Decision 1 (D-22): interaction defaults are per-grid options

`InteractionOptions` (`@bmesh/core` `interaction/interaction-options.ts`, passed as the `interaction` option) with these library defaults:

- `rowClick: "replace"`;
- `contextMenuSelection: "preserve"`: a right-click or the ContextMenu key never changes the selection;
- `escape: "clear-range"`: Escape clears the cell range and never the row selection;
- `selectionColumn: { header: "checkbox", pin: "start" }` (since 2026-12-23 the options of `selectionColumn()` of `@bmesh/react`, a column that the app imports, with the same defaults; phase P5, DV-05-49);
- `rangeLimit: 1000`.

The reference pages use `rowClick: "open"`. The finance pane keeps opening details on `rowDoubleClick` (OD-12). With `"open"`, a click opens the row except with Shift, on `detail > 1`, on an interactive target (`interactiveSelector`) or with a multi-cell range (§8.17).

**Rationale.** A right-click or an Escape must never wipe a 100k filter-described selection (E-69, E-70).

**Amendment (2026-12-24): what ends a cell range when the rows change.** The user picked the rows between two corners, and a copy must not take another one. The grid remembers the ids of the picked rows and compares them with the rows between the corners after a change. The range ends when a row that was not picked is there, even a single one, when a corner is in another group, when the corners swapped order, and when a live change or the user's own save moved a corner past a picked row. Picked rows that were never loaded have no id to compare: more rows between the corners than before end it. In doubt it ends. It stays when values change, when picked rows leave, and when rows above or below it change. Live, deferred and polled lists go by the same rule, and a drag goes on. The check runs once for a change of the rows, never for a value or a scroll (`selection/range-corners.ts`).

## Decision 2 (D-35): the accessibility contract

- `<BMesh.Grid>` carries the grid/treegrid role and needs an accessible name; it owns only rows and rowgroups.
- Roving focus (§8.20, INV-12). The Grid element is **one tab stop**: exactly one element inside it has `tabIndex=0`, initially the first header cell. Every other cell and every nested control is `tabIndex=-1`. The focus controller writes `tabIndex` and focus imperatively, and one delegated set of listeners on the Grid element serves header and body.
- Banner, state and error rows are one-cell rows in the roving order.
- `aria-current="true"` marks the open row only, never the focused cell.
- One shared `announcer` option: `undefined` means the internal region, `false` means silent, a function means the app announces.

## Decision 3: the Body scroller is exempt from axe `scrollable-region-focusable`

**Rule.** axe-core `scrollable-region-focusable` expects every scrollable region to be focusable or to contain a tabbable element.

**Scope.** One node only: the Body viewport (`.bmesh-viewport`, `role="rowgroup"`), and only while it carries an explicit `tabIndex=-1`. The specs filter that single node out of that single rule (`apps/examples/tests/axe-exemption.ts`). Any other node that trips the rule still fails, and so does a viewport without the explicit `tabindex="-1"`. Rule-wide `disableRules` is not used.

**Rationale.** The rule is a proxy for WCAG 2.1.1: content in a scroller must be reachable by keyboard. The Grid meets 2.1.1 through the WAI-ARIA APG grid pattern. The single tab stop sits on the active cell, which is often a header cell outside the scroller, and arrow keys, Page keys and Ctrl+Home/End move it to every row and column. Making the scroller a tab stop, or putting a permanent tab stop inside it, would break the one-tab-stop rule (INV-12). The viewport is an explicit `tabIndex=-1` because Firefox and recent Chromium would otherwise make a scroll container with no tabbable child into a tab stop of its own.

**Tests that replace the rule** (`apps/examples/tests/keyboard.spec.ts`, real browser, fresh load, keyboard only):

- T-KB-01: exactly one tabbable element in the Grid, and the viewport is `tabindex="-1"`. Tab enters on the first header cell, and Tab and Shift+Tab leave and return. This runs in Chromium and in Firefox (when Playwright Firefox is installed).
- T-KB-02: arrows include the header row and reach the last column, with real DOM focus and the cell in view.
- T-KB-04: PageUp/PageDown step by `max(1, floor(viewport/rowHeight) − 2)`. Ctrl+End reaches the last of 100,000 rows, which is outside the loaded window, with real DOM focus and the cell in view. Ctrl+Home returns to the first cell.
- After the active row is wheel-scrolled out of the virtualised window, the Grid still has exactly one tab stop, focus is on a grid cell and never on `<body>`, and Tab, Shift+Tab and arrows keep working.

## Consequences

- Specs that asserted the old behaviour (right-click selects, the second Escape clears rows, the viewport is a tab stop) were rewritten to assert D-22 and §8.20.
- A focused row that leaves the loaded window is not retained yet: today the retained slot needs the row in `rowIdByIndex`. Until it is, focus moves to a cell of the visible window (INV-12 fallback: never `document.body`).

## Note, 2026-12-28: a detail row has its own keys

Whatever has the focus in a detail row keeps its keys and the focus: the grid moved its own focused cell for a key of such an element, and pulled the focus back to that cell at its next publication. The focus controller takes the content of a detail row as not the grid's, whatever the tag of the element, and also for the cells of a grid that stands there. `data-bmesh-interactive` still says the same for an element elsewhere.

## Note, 2026-12-28: the controls of a detail row are reached with Tab

"Every nested control is `tabIndex=-1`" holds for the cells and rows of the grid, not for what an app draws in a detail row: those controls could be reached by no key. The grid leaves their `tabIndex` alone. They stand in the order of the page, and a detail row follows its parent row there, so Tab from a row goes into its detail and Tab or Shift+Tab leaves it. The cells of the grid stay one tab stop (INV-12), and a grid in a detail row keeps its own, which the sweep of the outer grid had taken away.

With several detail rows open their controls follow each other in row order, also from a cell of another row. To lead Tab only into the detail of the focused row, the grid would have to write `tabIndex` into elements of the app at each move and remember what it was: rejected.
