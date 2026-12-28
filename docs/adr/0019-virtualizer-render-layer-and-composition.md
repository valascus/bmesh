# Virtualizer, render-layer subscriptions, composition and geometry

Status: Accepted (Virtualizer part, P1; render-layer part, P2, 2026-12-23). Supersedes ADR-0004 (renderer mode abstraction). Source: the master plan D-5, D-13, D-26, D-34 (D-14 lands with the P2 composition work); phase plans the earlier plan §5 item 4 and the earlier plan (decisions D-P2-1, D-P2-3).

ADR-0004 promised a `Renderer` interface and a `RowSizingStrategy` that the core would ask for row tops and heights, so that variable-height and canvas renderers could ship as additions. Neither interface was ever written. What shipped is a fixed-height DOM renderer with offset math scattered through `viewport.ts`, the projection and the React row pool. Meanwhile three real problems appeared that the abstraction did not address: a scroll event re-rendered every mounted cell twice, content above about 17.9M px broke Firefox's scroll height, and a density change used the construction-time row height in one place and the live one in another. This ADR replaces the unbuilt abstraction with four decisions that are built or being built.

## Decision 1 (D-34): a Virtualizer and a geometry API replace the renderer abstraction

The seam is a pure core module, `packages/core/src/virtualizer/virtualizer.ts`, with no DOM, timers or framework dependency:

- It owns offset to index in both directions (`offsetOf`, `indexAt`), the total height, the window to mount (`window(overscan)`, with `firstVisibleIndex`/`lastVisibleIndex` inside it), anchoring (`captureAnchor`/`restoreAnchor`) and `scrollTopFor(i, align)` for `scrollToRow`.
- Row heights are `rowHeight` unless overridden. Overrides are stored as deltas in a Fenwick tree that is allocated on the first override; with uniform rows `offsetOf` and `indexAt` are O(1) arithmetic, otherwise O(log n). Measured heights live in a per-row-id `HeightModel` with a version for memo keys.
- `viewport-controller.ts` wires it into the grid. It is the single source of the base row height for both the projection metrics and the windowing, which removes the density bug where the projection read the option constant.
- `geometryOf(api)` (`packages/core/src/geometry/geometry-host.ts`) is the framework-neutral geometry API of master plan §7.8. The shell attaches DOM measurements; column and row rects derive from grid state, so a rect query never forces layout. Element accessors are read-only escape hatches that may return `null`.

A fixed-height DOM strategy is the only implementation, as in ADR-0004, but nothing now claims a pluggable renderer. A canvas or measured-height renderer would need a new decision (D-1 rules canvas out).

## Decision 2 (D-13): scroll-height scaling uses a paged offset above 10,000,000 px

The scaled domain engages when the total height exceeds 10,000,000 px, safely below Firefox's roughly 17.9M px limit. Then the physical scroll height is capped at the threshold and the Virtualizer maps physical to virtual position:

1. physical 0 maps to virtual 0 and the physical maximum to the virtual maximum, exactly;
2. a move of one viewport or less from the previous physical position moves the virtual position by the same px, so a wheel tick behaves as it does unscaled (E-27);
3. a larger jump (scrollbar drag, PageDown bursts, `scrollToRow`) maps proportionally;
4. when the local offset drifts more than one viewport from the proportional position, the physical position is rebased (`scrollTop()` changes, content does not move) and the caller writes it back to the DOM;
5. `scrollTopFor` remembers the exact virtual target of a long jump, so the DOM echo of the returned physical value (within 1 px) lands on the row.

Physical px stay in the snapshot, so React works unchanged in the scaled domain. The supported and tested maximum is 2,000,000 rows at 32 px in Chromium and Firefox; above that is unsupported (PF-MAXROWS, T-PF-08, T-VZ-08).

## Decision 3 (D-26): density is runtime state, and a change keeps the anchor and never fetches

`densityOf(api).setDensity({ rowHeight, headerHeight?, groupRowHeight? })` applies through `api.setViewport({ rowHeight })`: the Virtualizer recomputes once, `captureAnchor`/`restoreAnchor` keep the first fully visible row at the same pixel offset (INV-24), and nothing is fetched (INV-11, T-FD-04, T-VZ-05). The same capture-and-restore wraps measured-height corrections, insertions above the viewport and a total shrink (E-24, E-28, E-29). Since 2026-12-23 every list does it for each row that comes, goes or moves above the viewport, with live patches and after a refresh (T-VZ-12, T-VZ-14). In a flat list the rows that were whole on screen vote, or the one at the top edge when none was: the view follows a shift only when more than half of them went by exactly that many places, those that are gone counted in. The first of them that is still drawn keeps its place in pixels. Without such a majority the offset stays as it is. So a row that goes elsewhere by itself is not followed, nor a list in another order. The places are those where the rows are drawn, without detail and child rows, which vote with their row: opening or closing them is no shift, and a row that is held or on top counts where it is seen. The patches of one push are one step (T-VZ-12, T-VZ-14). Grouped views go by the first row on screen that is still there and did not go elsewhere by itself (since 2026-12-28, T-VZ-18). A vote on shifts does not fit there: opening a group between two rows moves one of them and not the other, and closing one takes most rows off the screen. But neither changes an order. So a row went by itself when it is in another group than before, or when it passed rows of its group and not they it; groups are compared with the groups beside them, and with a group goes what is in it. Who passed whom is told by how far each went: a block that passes 60 rows goes 60 places, and they go only as many as it has rows, both measured from the drawn rows that passed no other. So 15 rows that a bulk edit puts at the top of their group do not take the view along, although most rows on screen are theirs. A block that passes fewer rows than it has is the same as those rows going the other way, and then the view goes with the block. The rows just out of view count too, or nothing would tell that the first row went up. When every row on screen went, the view goes with the first one, as it does when a group went and its header is not drawn. Rows are compared only in a frame in which the first row has another index. A flat list does follow such a block when it has more than half of the rows on screen: to weigh the distance there too would cost every grid 57 bytes and changes other cases (2 of 300 random sequences). Nothing is corrected at offset 0, where new rows show, nor across a query change or a jump. From one pixel below the top on the rows keep their place: a border further down would move a list under someone who reads it. Core writes `--bmesh-row-height` and `--bmesh-header-height`. Presets are app data. `look` options (`banded`, `lines`) are data attributes on Root and never reach the adapter. Precedence: `density` and `look` are controlled options when the `useGridApi` option is supplied; the prop is then the only writer and the public setters return `validation` / `controlled-option`.

## Decision 4 (D-5): the render layer subscribes per row and cell (P2)

No component receives `GridSnapshot`. Rows are keyed by row id and memoised, and cells subscribe to `(rowId, columnId)` channels. Scroll goes DOM to rAF to Virtualizer, with at most one window commit per frame and none when the row-id window is unchanged. Horizontal scroll of the Body is the Body viewport's native scroll (amended 2026-12-21, see D-P2-1 below). Focus, selection, open row and highlights reach rows through `subscribeRowState(rowId)` and the composer, never through props. Pointer, key and context-menu events are delegated at the Grid element; scroll stays on the Body viewport. Layout effects run only with deps. The lint script `scripts/lint/check-no-snapshot-prop.ts` enforces the first rule. Composition (D-14: compound parts plus a one-piece default) lands with the P2 render work and is appended to this ADR when it does; the master plan names D-14 under ADR-0017 in its decision record and under ADR-0019 in §12.2, and this ADR takes it.

### D-P2-1: horizontal scroll is the Body's native scroll (amended 2026-12-21, supersedes the original D-P2-1)

_Original D-P2-1 (superseded):_ the P2 plan kept D-5's "one CSS variable or transform per pane container", added a cached column-window prefix with hysteresis and dropped the per-cell positioner, and held native horizontal scroll of the Body as a fallback needing owner approval.

**Amended 2026-12-21 (council budgets r2, owner sign-off).** The owner approved the D-5 amendment. D-5's horizontal-scroll sentence now reads:

> Horizontal scroll of the Body is the Body viewport's native scroll. While scrolling, no script writes a style on any body row, strip or cell, and no inherited custom property is written over row content. Pinned column panes are sticky inside the Body. Header, group and pinned-row bands are sticky inside that scroller where they can be. Otherwise they follow with at most one transform write per frame on one container per pane. Column virtualisation is adaptive: a grid mounts all columns up to a cell budget and virtualises wider grids with hysteresis. A column-window change is at most one non-urgent commit per frame.

Why: another grid renders all 32 columns, so its h-scroll is a pure compositor scroll (p95 19.2 ms); bmesh measured 55 to 76 ms. Native Body x-scroll also removes the header/body double-movement bug. Ranked strategy: (1) native Body x-scroll, deleting the row-strip translate and the inherited `--bmesh-scroll-x`; (2) adaptive column window by cell budget, mounting `min(all, floor(1,400 / mounted rows))` columns, with window changes as non-urgent commits; (3) trace first (finance-split scrolls at 3.5 ms p95, the flat page at 55 ms with similar cell counts). Rejected: `will-change` on strips. Deferred: a sticky-pane redesign. PF-HSCROLL is judged on the flat 32-column page as well as on finance-split.

### D-P2-3: the Body viewport is exempt from axe `scrollable-region-focusable`, and keyboard tests replace the rule

Roving focus leaves one tab stop, the first header cell, which sits outside the Body viewport, so axe flags the scroller. Only that node is exempt, the exemption is documented in ADR-0027, and it is replaced by tests: T-KB-02 and T-KB-04 reach the last row and column from a fresh load with real DOM focus, the grid keeps exactly one tab stop after the active row is scrolled out of the window, and the Body viewport gets an explicit `tabIndex=-1` (tab-stop count asserted in Chromium and Firefox). The decision went to a `fable-judge` at high effort. Starting focus on the first data cell only moves the failure, because it returns after any ArrowUp; moving the scroller would reopen D-5; the rule is a heuristic proxy for WCAG 2.1.1 that cannot see APG roving focus. R-NFR-02 forbids silent disables, not documented and scoped ones.

## Considered Options

- **Keep ADR-0004's `Renderer` and `RowSizingStrategy`**: rejected. They never existed, so the ADR described code nobody could read. The cost it accepted (an indirection per render path) bought nothing.
- **Linear scale factor above the threshold**: rejected. A factor of 6.4 makes one wheel tick skip about 6 rows.
- **A threshold of 8,000,000 px, or a documented 5,000,000-row maximum**: rejected. There is no evidence that 10M fails, and an untested number is not a promise.
- **Incremental `React.memo` on the snapshot-prop design**: rejected. Memo cannot help when the prop changes on every scroll event.
- **Variable heights through measurement only (TanStack style)**: rejected. Scrollbar math collapses on huge datasets when the total depends on measurement; estimates plus anchored corrections keep it stable.
- **Canvas rendering**: rejected by D-1 (accessibility, browser find, custom renderers, devtools).

## Consequences

- ADR-0004 is superseded. CONTEXT.md retires **Renderer Mode** in favour of **Virtualizer**.
- `GridApi` is unchanged by the Virtualizer; `geometryOf` and `densityOf` attach from outside, so the composition root needs no wiring.
- Every geometry-changing caller follows the contract: after `setScrollTop`, a geometry setter or `restoreAnchor`, compare `scrollTop()` with the DOM and write it when it differs.
- The Virtualizer is covered by `virtualizer.test.ts` (T-VZ-01..05, 07..10) and `packages/core/bench/virtualizer.bench.ts` (T-BN-06, 2M rows). PF-MAXROWS and the render budgets (PF-SCROLL, PF-HSCROLL, PF-COMMITS) are P2 gates.
- Part 2 (render layer) is Accepted since P2 closed on 2026-12-23. Its budgets are met, measured on a quiet computer (`docs/benchmarks/2026-12-23-quiet-run.md`); the first draw is locked at 100 ms and its first commit at 60 (council budgets r8, Z2). **The gate for vertical scrolling covers no pinned column**: pinning makes a frame about a third dearer, which has a page and a gate of its own from the release on (r8, Z4).
