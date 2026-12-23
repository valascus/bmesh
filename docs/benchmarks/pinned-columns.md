# What a pinned column costs in a scroll frame (Z4), 2026-12-23

Council v2-budgets r8, Z4. 100k flat rows, 32 columns, 1440x900, 4x CPU throttle, one new row (28 px) per frame, production build.
"Pinned" adds one column of 40 px at the start, like the checkbox column. Tool: `perf/browser/scroll-trace.mjs`; the page is
`bmesh.html?boxes`, and its floor is a copy of the same page with the same pinned cells, scrolled with plain DOM calls.

```sh
node perf/browser/scroll-trace.mjs --dirs "plain=<build>,pinned=<build>?boxes" --floors floor --gate out.json --judge pinned
```

`perf/quiet/run.mjs` measures it for every build that has the page, and reports `pinnedP50OverFloor` and `pinnedP95OverFloor`.

**When `selectionColumn()` lands** (P5-d): in `apps/examples/perf/bmesh-host.tsx`, `BOXES` becomes `selectionColumn<PerfRow>()`. The
query, the floor and the tools stay.

The computer was in use (load 38 to 80%). Read the pairs, not the single numbers.

## Where the time goes

CPU ms per frame at p50, by kind of work; medians of 5 rounds in turns.

| Kind | No pinned column | Pinned, before | Pinned, after | Floor, pinned, before | Floor, pinned, after |
| --- | ---: | ---: | ---: | ---: | ---: |
| script | 4.7 | 5.0 | 4.8 | 1.4 | 1.3 |
| style | 0.6 | 0.6 | 0.6 | 0.6 | 0.5 |
| layout | 1.7 | 1.8 | 1.7 | 2.0 | 1.8 |
| pre-paint | 0.4 | 1.0 | 0.9 | 1.0 | 1.0 |
| paint | 0.5 | 0.5 | 0.6 | 0.7 | 0.6 |
| **layerize** | **1.3** | **5.3** | **3.2** | **5.9** | **3.5** |

(The floor before is from a session of its own.)

- It is not script, and not layout: one more pane per row costs nothing that can be measured there.
- **It is the layers.** A sticky pane is a compositor layer, so that it stays in place while the compositor scrolls. There is one per
  mounted row, about 50. The browser decides in each frame that changed something what goes into which layer.
- **It is the browser's work:** the floor pays the same. With panes that are not sticky the floor costs what it costs without them.

## What was saved

Every data row was a stacking context, because of its `transform` and `contain: layout`. The strip of a row was therefore painted after
the pane of the row before it, and the browser had to check it against all layers so far. Now a data row has its place in `top`, its strip
is a stacking context, and all panes lie over all strips. The strips come first and share a layer.

| Paired, after less before, with a pinned column | Rounds | Layerize | Better | Frame, p50 | Better |
| --- | ---: | ---: | ---: | ---: | ---: |
| First version | 6 | -2.3 | 6 of 6 | -3.2 | 5 of 6 |
| Panes with a height | 6 | -2.8 | 6 of 6 | -4.2 | 5 of 6 |
| Final | 5 | -2.2 | 5 of 5 | -2.8 | 3 of 5 |

Without a pinned column (8 rounds): layerize -0.2, better in 8 of 8; the frame -0.5, better in 4 of 8, which is noise. The same build
twice differed by -1.9 to +6.5 in single rounds.

Horizontal scroll (6 rounds, 12 px per frame): p50 -0.1 without and -0.6 with a pinned column, better in 5 of 6 each; p95 the same.

Over its own floor, as the gate counts (limit 1.75 from the release on; X4):

| | p50 | p95 |
| --- | ---: | ---: |
| Pinned, before | 1.35 | 1.48 |
| Pinned, after | 1.41 | 1.34 |
| No pinned column, before | 1.63 | 1.81 |
| No pinned column, after | 1.56 | 1.81 |

The two values of 1.81 are over 1.75, before and after, on a computer in use; the quiet runs of the same day had 1.65 and 1.71.

**The ratio hides the saving**, because the floor is a copy of the page and got cheaper too. It also divides each run by its own time for
style, layout and layers: a page with dear layers looks good. Compare builds by the paired milliseconds.

## What is left

About 2.5 ms of a frame, of layers and pre-paint, are the browser's price for a pane that never comes late. Ways to avoid it, and why not:

| Way | Why not |
| --- | --- |
| Sticky only after the first horizontal scroll | the pinned cells come late in its first frames: the compositor does not wait for a style |
| One sticky box with the pinned cells of all rows | the cells leave their rows: another reading order, focus order and row events |
| Fewer rows outside the window | they are the reserve for a fast scroll |

**Later the same day:** a grid whose columns all fit cannot scroll sideways, and its panes are not sticky any more. That is a
`scroll-state()` container query, answered after the layout and before the paint of the same frame, so no pane is late (T-CP-43). Measured
in [items-page.md](items-page.md).

## What had to stay as it is

- Screenshots before and after are the same to the pixel: pinned at both ends, two horizontal positions, left to right and right to
  left. With groups, a selected, a focused and a hovered row they differ by 1 of 255 in the tint of the selected row (dithering).
- A theme can make rows higher than `rowHeight` (28 px in a theme for 32). The next row covers what is too much. A pane would now cover a
  group row below it, so it has the height of the row's place inline. `apps/examples/tests/bmesh-pinned-rows.spec.ts` holds this, the edges,
  and that the last row does not make the grid scroll further.
- The elements, their order and their attributes did not change.
