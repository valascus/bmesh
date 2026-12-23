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

## The second round, 2026-12-23

Base `90f00ae`, final `36ceebc`. Production builds in turns in one browser, 4x throttle, on a computer that other work kept busy.
Each step is a commit of its own.

| Step | Commit | Per frame |
| --- | --- | --- |
| 1. No plan while the blocks of the last one are all ready (X5) | `d526071` | 0.5 to 0.3 ms outside the publication (profile) |
| 2. A scroll derives the window alone: no row states, no selector state, no chrome listeners | `0271c76` | the publication, with 3 and 4: 1.2 to 0.6 ms (profile) |
| 3. The aria of a row that stays is one object; the fill keeps one timer that a frame puts off | `32f0ea1` | not told apart from 2 by the clock |
| 4. Row metrics come with the structure (two selectors less); the format hook has no highlights | `b6997db`, `10f87b0` | not measured alone |

CPU time over the run's own render median, difference to the base in the same round; negative is better.

| Session | Rounds | Script | p50 | p95 | Over the floor, p50 | p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Step 1, first version | 6 | -0.04 | -0.02 | +0.10 | 1.73 to 1.70 | 1.66 to 1.59 |
| Steps 1 and 2 | 5 | -0.09 | -0.09 | -0.43 | 1.66 to 1.59 | 1.69 to 1.47 |
| Steps 1 to 3 | 5 | -0.10 | -0.11 | -0.04 | 1.66 to 1.56 | 1.69 to 1.64 |
| Final | 6 | -0.14 | -0.15 | -0.36 | 1.71 to 1.67 | 2.01 to 1.69 |
| Final, again | 7 | -0.09 | -0.10 | -0.21 | 1.69 to 1.63 | 1.75 to 1.65 |

At p50 every round of three sessions got better (5, 5 and 7), and 5 of 6 of the first final one. p95 moves by more than the steps save, so
only its direction counts. The base is 1.66 to 1.73 here and 1.87 in the quiet run: the quiet run decides about the gate.

Counts per frame are as before: 1 row in, 1 out, 38 nodes, the same attribute writes. Timers went from 2 to at most 1. After a scroll
the hidden columns now fill in after 120 to 240 ms without an event, where it was 120.

**What makes a skipped plan safe.** Only a scroll may skip. The window has to want the same blocks, in the same direction and at the
same read-ahead, with nothing on its way. The blocks are asked for their state each time, so one that went stale is read again.
Any other cause for a plan forgets the last one. Soak: seeds 160001 to 160060, 100 steps, plain and deferred views.
A frame that moves the window still publishes once: that publication brings the new row. Grouped views still plan every frame.

## The opening of a group with rows

One opening on `perf-finance-split-grouped` is one commit with the 23 rows on screen. All 15 columns are visible. The overscan follows
in 4 idle commits, after the measured work. So nothing is made for rows outside the window, and no second commit counts.

Done for each cell where once per row is enough, and fixed: the state of the row (`85bf28f`) and the place of the row in the
group tree (`4d7cad7`). The lookup went from 3.7 % to 1.3 % of the commit in the profile.

**No saving in time is shown.** With 9 pages per build, each over its own floor: 2.80 to 2.66 at the median, but a paired mean of
+0.04, and single pages from 1.95 to 4.06. A build against a copy of itself differs by 4 to 7 ms of about 60. The limit is 2.

The rest is mostly React making the component cells (7 of 15 columns: app renderers, checkbox and actions). Setting the properties
of new elements is 23 % of the commit, those of the app's own elements included.

## Forced layouts (2026-12-23)

The limit is 0. The trace showed one or two per run of 120 frames, with two causes:

- **The grid.** The live region changed its text in a timer: "3 rows loaded" goes away after 1 s, a selection is said after
  250 ms. The next scroll event reads `scrollTop`, and had to lay out the page for it. The region now writes in an animation
  frame, where the layout follows anyway (T-PF-14).
- **The tool.** It began 600 ms after the jump. On a computer in use the fill of the jump was not over, or had not begun, and
  its rows were laid out by the first step. It now waits until the fill is over.

`scroll-trace.mjs --forced` names the code that read the layout. It selects a row as the run begins, so that an announcement is
written and cleared during every run; without that the longer wait would hide the first cause. 3 runs each: 9 forced layouts
before, 0 after. With wheel input and no script that scrolls, 5 runs each: 5 before, 0 after.

**Known limit.** A scroll that begins while the fill of a mount or a jump still runs can force one layout. The fill puts the
missing columns and the overscan into the document in slices of 3 rows, each in idle time after a frame. The first scroll event
comes at the start of the next frame, before the browser has laid out that slice, and has to read `scrollTop`. It happens once: the
event puts the rest of the fill off until the scroll rests. A slice inside the frame would avoid it, and would make frames longer
that have no scroll at all. `scroll-trace.mjs` waits for the end of the fill, so its count does not show this.

The quiet run takes the largest round of a count with the limit 0, and not the median: one bad round of five fails.

## What is left

| Step                                              | Could bring             | Cost                                                              |
| ------------------------------------------------- | ----------------------- | ----------------------------------------------------------------- |
| A tab stop check per publication and per new row    | about 0.25 ms a frame   | `interactions/`: `scheduleRestore` and the mutation observer      |
| Elements of rows that stay, kept between renders   | about 0.1 ms a frame    | bytes in a typical grid                                           |
| No plan for a scroll in a grouped view             | not measured            | a second memory of blocks, per group, in core                     |
| Fewer attributes and styles on component cells     | group opening, scroll   | cells that React does not write alone                             |
| Rows drawn by the row writer, not by React        | up to 1/2 of the script | a rewrite of the row path: app renderers, focus, tree cells       |
| Rows placed with `top`, no clip on the main strip | about 5 % of the floor  | CSS only; needs the theme screenshots, pinned columns and RTL     |

The CSS step was tried on the floor alone, in 3 runs.
