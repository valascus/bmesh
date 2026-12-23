# What the Items page costs, and why, 2026-12-23

The reference page with every option on (4,532 rows, 13 columns, checkboxes and actions pinned, child rows, status chips,
totals, bulk bar), production build, 1440x900, 4x CPU throttle. Tool: `perf/browser/items-trace.mjs`.

```sh
node perf/browser/items-trace.mjs --dirs "base=<build>,new=<build>,copy=<the first build again>" --do down,sideways,tick,all,mount
```

**How it is measured.** CPU ms of the main thread per frame, by kind of work, as `scroll-trace.mjs` counts them. The floor is a copy
of the whole page without its scripts. A computer in use makes two pages of the same build differ by up to a third, so a round is
**one** page: the builds take turns in a frame of it, on one thread, there and back again. The two slow cores are left out. "Copy"
is the first build again: the noise.

The server of the page is in memory, and so it worked on the thread that was measured: 14 of the 17.8 ms of a select-all were the
demo server adding up 4,532 amounts, and about 25 ms of a mount were its sort and its totals. The perf page now answers a question
that was asked before from a record.

## Before and after

4 rounds (3 for the mount and at 1920 px); "lower in" counts the rounds in which the new build was lower. The computer was in use, and
its speed changed by half between the sessions: compare within a row only.

|                                             | Before |    After | Paired difference | Lower in | Copy | Floor |                               Limit |
| ------------------------------------------- | -----: | -------: | ----------------: | -------: | ---: | ----: | ----------------------------------: |
| Sideways, 12 px a frame, p95                |   14.2 |  **7.8** |              -7.5 |   4 of 4 | -2.0 |   3.7 |                                  10 |
| Sideways, p50                               |    8.9 |      5.1 |              -4.4 |   4 of 4 | -0.3 |   2.8 |                                     |
| Down, a row a frame, p95                    |   55.7 | **46.9** |              -8.9 |   4 of 4 | -1.9 |  31.7 | 1.75 x floor: 1.75 before, 1.48 now |
| Down, p50                                   |   38.7 |     37.4 |              -3.2 |   4 of 4 | -1.9 |  25.1 |                                     |
| Down at 1920 px, where all columns fit, p95 |   41.8 | **29.9** |             -11.4 |   3 of 3 |      |  27.7 |                                     |
| Down at 1920 px, p50                        |   29.8 |     20.3 |              -9.5 |   3 of 3 |      |  18.3 |                                     |
| Script of ticking a row, bulk bar included  |    2.4 |      2.2 |              +0.1 |   1 of 4 |    0 |       |                                   4 |
| Script of select all, bulk bar included     |    3.0 |      2.7 |              -0.3 |   3 of 4 | +0.2 |       |                                   4 |
| Mount to the paint, all CPU                 |    296 |      302 |               -21 |   2 of 3 |   -2 |       |                                     |
| Mount, script                               |    210 |      202 |               -15 |   3 of 3 |   -9 |       |                                     |

At 1920 px the floor is a copy of the page before the change, with sticky panes. The limit of the vertical scroll is judged here by p95 over
p95; `scroll-trace.mjs` divides each run by its own render time first.

**The mount is not solved.** What is certain is counted and not timed: the page renders once before its first rows and not three times, its
header menus once and not twice, and 5 layouts are forced and not 7. In time that is about 15 ms of script, hardly more than the noise.

**The bare grid** (100k rows, the same builds): scrolling p50 12.7 against 13.0 and 12.9 for the copy; an arrow key 5.3 ms of script
against 5.8 and 5.3 (10 rounds); toggle and mount within the noise. The first version of the `scroll-state()` rule cost a select-all 0.2 ms
of style; it is now not asked of empty panes, and the difference is 0.01.

## The causes

ms per frame or act at 4x, from paired rounds with the part taken away, or before and after the fix.

| Cause                                                                                                                                      |                                          Cost | Whose               | Now                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------: | ------------------- | ------------------------------------------------------------------- |
| Sideways: the totals row got `--bmesh-scroll-x` in each frame. It is inherited: the browser styled, painted and layered the row again      |                                 3.7 (p95 5.3) | library             | moved by the scroll-driven animation of the header                  |
| Down: `.bmesh:not(:has([data-bmesh-tree-toggle]))`, asked again of the whole grid with every row; and `:has()` on each row for its actions |                                           2.6 | library             | an attribute that the viewport writes; `:has()` on the actions cell |
| Each row with actions, and each header cell, listened to every snapshot for a new language: two calls per row and frame                    |                                     under 0.5 | library             | a channel for words                                                 |
| Down, all columns fit (1920 px): two sticky panes per row, though nothing can scroll sideways                                              |                                 4.9 (p95 6.6) | library             | sticky only while the grid can scroll sideways (`scroll-state()`)   |
| Mount: the popup container came through `ref={setState}`: the whole page rendered twice                                                    |                            script 13, style 5 | page                | made before the first render; dev warning `portal-container-late`   |
| Mount: the height of the page header, kept in the page for a side panel that is closed: a forced layout, and a third render                |                            in the row "mount" | page                | measured by the open panel                                          |
| Down, columns do not fit: the layers of two sticky panes per row                                                                           |                                           3.5 | browser             | stays, see [pinned-columns.md](pinned-columns.md)                   |
| Down: cells that keep their clip (chips, truncated text, actions)                                                                          |                                           2.6 | browser             | stays                                                               |
| A status chip as a component                                                                                                               |                                             1 | page and library    | stays                                                               |
| Case ID and actions as components, truncation, totals, view state and bulk bar in a vertical scroll                                        |                      not measurable (under 1) |                     |                                                                     |
| Header menus and toolbar in a mount                                                                                                        | about 110 script, 14 style (before the fixes) | library and Base UI | half of it was the second render                                    |

Child rows cost 3.2 ms of style before, and nothing that can be measured now. The page has no conditional formats, and its linked
tables are at work only in the split layouts: neither was measured.

**Component cells were the first suspect, and are not the cause.** A row that comes in mounts four small React trees. Without all four, and
without child rows, a frame has 1.4 ms less script and 2.7 less layers: the actions column is the second sticky pane.

## What changed on screen

- After the first sideways scroll the numbers of the totals are smoothed in grey and no longer per subpixel, as the header has it since
  v2: the browser does that for a layer that an animation moves. Up to 87 of 255 in 1,781 pixels at the edges of the digits; places and
  sizes are the same.
- With all columns in view the tint of a selected row differs by 1 of 255 (another layer, another rounding).
- A focused parent row that was scrolled away no longer keeps the room for a chevron in the rows on screen.
- All else is the same to the pixel: 1440 and 1920 px; at the top, scrolled, hovered, ticked, all ticked.

## The mount, second round

`perf/browser/mount-trace.mjs`: all builds are alive in frames of one page and take turns mount by mount. **Unthrottled, 60 to 90 pairs
have a standard error of 0.4 ms in a mount of 30**; at 4x it is about 10 ms on the same computer in use. So causes are compared at 1x, and 4x only says how high it is.

Each part taken away from the page as it was (1x, CPU ms, median of 60 pairs, ± one standard error):

| Part                                                             |                               CPU | of it script |
| ---------------------------------------------------------------- | --------------------------------: | -----------: |
| Controls of the header cells: two menus for each column          |                          4.0 ±0.3 |          2.5 |
| Component cells: chips, case ID, actions (and their pinned pane) |                          3.1 ±0.3 |          0.7 |
| Checkbox column                                                  |                          1.5 ±0.3 |          0.4 |
| Two grids that are not on screen (70 pairs)                      |                          1.6 ±0.4 |          1.2 |
| Toolbar; totals; editing and drafts; views; bulk bar             | each under 1, not told from noise |              |

| Mount, 60 pairs, medians                                  | Before |    After | Paired difference |      Copy |
| --------------------------------------------------------- | -----: | -------: | ----------------: | --------: |
| CPU to the paint, 1x                                      |   31.8 | **27.5** |         -4.4 ±0.5 | -0.1 ±0.4 |
| Script, 1x                                                |   17.9 | **13.9** |         -4.2 ±0.1 | +0.3 ±0.2 |
| Forced layouts                                            |      7 |        6 |                   |           |
| CPU, the page with one grid, 1x (before: another session) |   30.2 | **25.9** |                   |           |
| Bare grid, 100k rows, CPU, 1x                             |        |          |          0.0 ±0.1 | +0.1 ±0.1 |

- **Menus and dialogs are made with their first press** (`packages/base-ui/src/late-trigger.tsx`). Not on hover or when the browser is idle:
  the first press makes the menu in its own event, so there is nothing to prepare, and no button is replaced.
- **The selection makes an `AbortController` when it asks something**, and not two or three for each grid: aborting one makes an error with its stack.
- Tried and taken out: reading the first layout of `onLayout` in the next frame. It saved this page about 0.7 ms more (-5.1 ±0.4,
  in another session), and cost the bare grid 0.2 ms of layout. It is right only when somebody listens, which is not known in that commit.

## What is left

- **Down, about 12 ms of p95 are out of reach on this page while its columns do not fit.** The floor alone needs 17 to 25 ms at p50, by the
  speed of the computer. About 5 of it are the layers of the pinned panes.
- **Script in a vertical frame, 9 to 13 ms against 6 for the bare grid.** It is spread thin: React's render and commit of the row 5, the
  store and its listeners 2, the checkbox 0.5, amounts 0.4. No function is above 0.6. Chips and kebabs drawn from a template, as text cells
  are, could save 1 to 2; that needs a renderer that is not React, which is a design question.
- **The mount.** 26 ms of CPU at 1x also with one grid. Spread thin: rows and cells, the text fit, React, the first size of the viewport.
  The two grids that are not on screen are 1 to 1.6 ms; the page links them and saves one view for all, so it makes them at once.
- The bulk bar of the page listens with `api.subscribe`, which is called in each scroll frame (0.2 ms).
- `perf-finance-split` was not measured again.
