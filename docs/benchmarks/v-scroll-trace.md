# Where a vertical scroll frame goes (PF-SCROLL), 2026-12-22

100k flat rows, 32 columns, 1440x900, 4x CPU throttle, one new row (28 px) per frame, unminified production build.
Tool: `perf/browser/scroll-trace.mjs`. "Before" is `7432e2d`, "after" is `542b489`.

**Read the numbers as ratios.** The computer was 82 to 88 % busy. Times are the main thread's CPU time x 4 (`tdur`), not
wall time. A browser process also runs up to 1.5x slower or faster than the next one, probably by the kind of core it
gets. Style, layout, pre-paint, paint and layerize are the same work before and after (one row in, one out, same nodes),
so each run is divided by its own median of those five: "render". This was chosen after the raw times disagreed (below).

## A frame by kind of work

600 frames each, ms at 4x. "Slow" is the mean of the slowest 5 %.

| Kind      | Before, median | After, median | After, slow | Floor, median |
| --------- | -------------: | ------------: | ----------: | ------------: |
| script    |           10.1 |           8.1 |        11.9 |           1.4 |
| style     |            0.7 |           0.8 |         1.1 |           0.7 |
| layout    |            2.4 |           2.6 |         4.4 |           2.5 |
| pre-paint |            0.6 |           0.6 |         1.2 |           0.6 |
| paint     |            0.8 |           0.8 |         1.3 |           0.8 |
| layerize  |            1.8 |           1.9 |         2.5 |           1.7 |
| gc        |              0 |             0 |         2.1 |             0 |
| other     |            2.4 |           2.5 |         4.3 |           1.9 |
| **all**   |       **19.0** |      **17.5** |    **28.8** |       **9.7** |

One row costs that much because half the frame is script, spent mostly around the row and not on it. In the profile after
the fixes, React's render and commit are about half of the script, core's plan and publication about a quarter.

## The floor

The same page with ready-made copies of the same rows, inserted and removed with plain DOM calls.

| CPU time / render, median of the runs | Before | After | Floor |
| ------------------------------------- | -----: | ----: | ----: |
| p50, throttled                        |   2.99 |  2.59 |  1.51 |
| p95, throttled                        |   3.59 |  3.34 |  2.16 |
| p50, not throttled                    |   2.82 |  2.48 |  1.52 |
| p95, not throttled                    |   3.24 |  2.83 |  1.69 |

At the median the grid was 1.9x the floor and is 1.6x to 1.7x now. Cloning the rows in the frame costs the same as
inserting ready-made ones (1.54).

## Slow frames

- **p50** is the work above. Every frame does the same: 1 commit, 1 row in, 1 out, 38 nodes, 0 forced layouts.
- **p95 has no single cause.** Of the 30 slowest of 600 frames, 5 were among the first nine, 6 had a garbage collection,
  19 had neither. Those 19 fall on other steps in each run, with extra time in script, layout or "other". The floor
  spreads too (p95 / p50 1.1 to 1.4; the grid 1.1 to 1.3), so much of this is the browser and the busy computer.
- **The first nine frames** after a mount or a jump take in two rows each: the overscan that the first commit left out. This
  happens only when the scroll starts before the fill, as in `grid.perf`. It cost 3 ms in one build, nothing in the other.
- **p99 is garbage collection:** 1 to 4 % of the frames. Without them p99 goes from 33.0 to 25.7 (before), 27.8 to 25.3 (after).
- **Not causes:** requests (0 in 120 frames, so no block lands) and the idle fill (it pauses during a scroll).

## What was fixed

| Per frame                                      | Before | After |
| ---------------------------------------------- | -----: | ----: |
| Searches of the whole grid for tab stops       |      3 |     0 |
| Attribute writes on rows that stay or leave    |      3 |     0 |
| `removeAttribute` calls on the row that leaves |     11 |     0 |
| Rows whose state is compared and applied again |    all |     0 |

1. Tab stops: a frame checks the row that enters. The whole grid is searched once when the scroll rests, and on Tab.
2. `aria-rowindex` and the like are applied again only when they changed.
3. A row that leaves the window is not cleaned first: its element goes with it.

Script / render, medians, over six alternating sessions of 5 or 6 runs per build. In each session every run after is below
every run before.

| Session                            | Before | After | Ratio |
| ---------------------------------- | -----: | ----: | ----: |
| Fixes 1 and 2, throttled           |   1.53 |  1.06 | 0.69x |
| the same, scroll right after mount |   1.45 |  1.08 | 0.74x |
| the same, throttled                |   1.52 |  1.12 | 0.74x |
| the same, not throttled            |   1.33 |  0.91 | 0.68x |
| All three, throttled               |   1.58 |  1.22 | 0.77x |
| All three, not throttled           |   1.44 |  1.06 | 0.74x |

**The raw times do not all agree.** Median CPU time went 28.6 to 23.0, 17.7 to 16.8, 30.1 to 18.7 and 19.0 to 17.5 ms
throttled, and 3.5 to 3.1 ms not throttled; but in the last session it went **up**, 3.1 to 4.0 ms. Render rose there from
1.1 to 1.6 ms for the same nodes: slower processes. Fix 3 shows no gain of its own in time, only in counts.

`commit-budgets.test.tsx` ("PF-SCROLL a scroll frame writes the row that enters alone…") holds the counts; it fails on the
old code.

## Can 12 ms be reached?

Estimates, not measurements: the quiet runs of `f38cbfb` (p50 13, p95 21 to 23, p99 26 to 27) times the ratios above.

|     | Grid now, estimate | Floor, estimate |
| --- | -----------------: | --------------: |
| p50 |        11 to 12 ms |      about 7 ms |
| p95 |        18 to 21 ms |     11 to 14 ms |
| p99 |        23 to 24 ms |               — |

p95 of 12 ms is about what the browser needs for these cells without any grid. This design does not reach it.

## What is left

| Step                                              | Could bring             | Cost                                                              |
| ------------------------------------------------- | ----------------------- | ----------------------------------------------------------------- |
| No plan and publication when the window is loaded | up to 1/4 of the script | edits in core `fetch` and `projection`, where other branches work |
| Rows drawn by the row writer, not by React        | up to 1/2 of the script | a rewrite of the row path: app renderers, focus, tree cells       |
| Rows placed with `top`, no clip on the main strip | about 5 % of the floor  | CSS only; needs the theme screenshots, pinned columns and RTL     |

The CSS step was tried on the floor alone, in 3 runs.
