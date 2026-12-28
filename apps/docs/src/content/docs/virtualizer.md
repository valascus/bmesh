---
title: Virtualizer
summary: Row offsets, the scaled scroll domain for millions of rows, and scroll anchoring.
group: internals
order: 33
---

`createVirtualizer` is the pure vertical geometry engine behind the grid body. It has no DOM,
timers or framework code, so it can be driven from any scroll container. This is engine: it is exported from [`@bmesh/core/internal`](../internal/), without a promise.

```ts
import { createVirtualizer } from "@bmesh/core/internal";

const v = createVirtualizer({ rowHeight: 28, viewportHeight: 560 });
v.setCount(2_000_000);

el.addEventListener("scroll", () => {
  v.setScrollTop(el.scrollTop);
  if (v.scrollTop() !== el.scrollTop) el.scrollTop = v.scrollTop(); // rebase (scaled domain)
  const w = v.window(10); // a VirtualWindow
  content.style.height = `${w.scrollHeight}px`;
  rows.style.transform = `translateY(${w.startOffset}px)`;
  render(w.firstIndex, w.lastIndex);
});
```

`CreateVirtualizerOptions` takes `rowHeight`, `viewportHeight` and an optional `scaleThresholdPx`
(default `DEFAULT_SCALE_THRESHOLD_PX`, 10,000,000).

## Two coordinate spaces

| Space    | Used by                                                                                                         |
| -------- | --------------------------------------------------------------------------------------------------------------- |
| virtual  | `offsetOf(i)`, `indexAt(px)`, `totalHeight()`                                                                   |
| physical | `setScrollTop`, `scrollTop()`, `window().startOffset`, `window().scrollHeight`, `scrollTopFor`, `restoreAnchor` |

Below the threshold the two are equal. Physical values go straight to the DOM.

## Heights

Every row is `rowHeight` unless overridden. `setOverrides(map)` replaces all overrides (index to
absolute px, O(n)). Overrides live as deltas in a Fenwick tree that is only allocated on the first
override, so uniform rows cost O(1).

## Scaled domain

When `totalHeight()` exceeds the threshold, `scaled()` is true and the physical scroll height is
capped at the threshold. The mapping uses paged offsets:

1. Physical 0 and the physical maximum snap exactly to virtual 0 and the virtual maximum, so the
   last row is always reachable.
2. A move of at most one viewport (a wheel tick, arrow keys) moves the content by the same number
   of pixels.
3. A larger jump (scrollbar drag, `scrollTopFor` far away) maps proportionally.
4. When the local offset drifts more than a viewport from the proportional position, `scrollTop()`
   is rebased. The content does not move; write the new value to the DOM.

The supported maximum is 2,000,000 rows at 32 px.

## Anchoring

An `Anchor` is the first fully visible row and its distance below the viewport top. Capture it
before a geometry change and restore it after, so that row stays put (± 1 px):

```ts
const anchor = v.captureAnchor();
v.setRowHeight(24); // density change; or setOverrides, setCount
if (anchor) el.scrollTop = v.restoreAnchor(anchor, anchor.index /* new index of the row */);
```

Use it for density changes, measured-height corrections, rows inserted above the viewport and a
total that shrinks below the scroll position (the position clamps to the new maximum). Without
capture and restore, a geometry change keeps the virtual scroll position, clamped.

`scrollTopFor(i, "start" | "center" | "end" | "nearest")` returns the physical scrollTop that shows
row `i`; in the scaled domain the DOM echo of that value lands on the row exactly.

## Height model

`createHeightModel` returns a `HeightModel`: measured heights by row id win; detail rows otherwise
use an estimate and other rows the base row height. `version()` increases on every effective change,
for memo keys. `CreateHeightModelOptions` takes `rowHeight` (a getter, so the virtualizer stays the
single source of density) and `detailRowEstimatedHeight` (default 96).

The `Virtualizer` interface is the full contract.
