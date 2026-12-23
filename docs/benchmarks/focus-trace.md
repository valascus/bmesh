# Where a focus move goes (PF-FOCUS), 2026-12-23

One ArrowDown on 100k flat rows, 32 columns, 1440x900. "Before" is `90f00ae`. Tool: `perf/browser/focus-trace.mjs`. It
moves the focus as `grid.perf.spec.ts` does (one key up to its paint, minus the same loop without a key), with the builds
and the floor open in one browser, in turns move by move.

**The computer was in use.** The same build read 3.5 ms in one run and 5.5 ms in another, so only compare columns of
one run. Two of its sixteen processor cores (14 and 15) are half as fast as the others: the runs leave them out
(`start /affinity 3FFF`), because a page that lands there reads double. The quiet run is still to be made.

## Result

Script ms per move, median of all moves (lowest to highest round). The paired column compares the same move of two builds.

| Throttle  | Rounds |              Before |               After |               Floor |     After - before, paired |
| --------- | -----: | ------------------: | ------------------: | ------------------: | -------------------------: |
| none      |      5 | 0.71 (0.68 to 0.75) | 0.51 (0.49 to 0.54) | 0.22 (0.21 to 0.24) | **-0.20** (-0.24 to -0.13) |
| 4x (gate) |      7 | 5.35 (4.38 to 6.74) | 4.03 (3.29 to 4.87) | 1.76 (1.37 to 2.03) | **-1.22** (-1.91 to -0.93) |

- A quarter of the script is gone (28 % without throttle). Style and layout did not change: 0.3 ms each without throttle,
  the same in the floor. The browser reports them apart from script.
- In the calmest run, with a build that differs from the last one only in the timers of the tooltip, before was 3.52, after
  2.60 (2.42 to 2.80) and the floor 1.07.
- **The aim of 2.5 ms is not proven.** A quarter off the 4.14 ms of the last quiet run is about 3.1 ms: at the limit of
  3 ms, not under it with room. Only the next quiet run can tell.

## The floor

A copy of the grid's own document with one listener: find the next cell, move `tabIndex`, `scrollIntoView`, `focus`,
and the marks on both cells. It takes 1.1 to 1.8 ms at 4x, so the browser does not make 3 ms impossible, and the gate can
stay as it is. The grid was at 3.0 to 3.3 times the floor and is at 2.3 to 2.4 times.

If the quiet run lands on either side of 3 ms from one time to the next, a gate against the floor says more, as for
PF-SCROLL and PF-GROUP. Proposal: script at most **2.5 times the floor** of the same run.

## Where the time goes

Profile at 4x, 160 moves of each, ms per move with everything a function calls. A profile makes everything slower, and it
counts the style and layout that a call forces. Rows that are indented are part of the row above.

| Part                                       | Before | After | Floor |
| ------------------------------------------ | -----: | ----: | ----: |
| **The whole key press**                    |   5.54 |  4.47 |  2.31 |
| `focus()`, with the listeners it calls     |   1.35 |  1.35 |  1.09 |
| `scrollIntoView()`                         |   0.54 |  0.52 |  0.49 |
| React's own listeners on its root          |   0.43 |  0.45 |  0.26 |
| Telling the grid (`focusCell`)             |   1.66 |  0.84 |     - |
| - the row states and the marks on two rows |   0.60 |  0.51 |     - |
| - the state for selectors                  |   0.24 |  0.12 |     - |
| - React asking its stores                  |   0.31 |     0 |     - |
| Laying out the columns again               |   0.16 |     0 |     - |
| Writing out the saved state (`getState`)   |   0.15 |     0 |     - |
| Looking up cells                           |   0.35 |  0.28 |     - |
| Garbage collection                         |   0.18 |  0.04 |  0.04 |

A 0 is below the 0.01 ms the tool lists. React's listeners run partly inside `focus()`.

No React commit happens for a move. The first moves after a mount can share their time with the fill of the columns; the
tool waits 2 s for it.

What one key called, counted: 44 row states and 342 deep compares (now 4 and 22), 77 store checks by React (64 of them
header cells that listen for another language), 3 times the saved state.

## What was changed

Script at 4x, paired with the step before, 7 rounds in one run. That run used the tooltip timers that were taken back.

| Change                                                                                                       |   Saving |
| ------------------------------------------------------------------------------------------------------------ | -------: |
| The key reads only what it needs; no restore of the focus in the next frame after the grid's own move        |     0.23 |
| The column layout is kept; header cells do not ask for the language                                          | 0 (±0.5) |
| A focus move is told to two rows and to what reads the focus. The rest hears of it with the next publication | **0.98** |
| The focus controller does not work out again the cell that it has just chosen; less code                     |     0.11 |

The second one shows in the profile and not in the clock. It stays because it costs next to nothing.

A large selection gains more than this table says: each key used to write out the whole selection (`getState`).

## Tried and dropped

- `tabIndex` before `scrollIntoView`, for one style pass instead of two: no difference.
- Class and attribute writes without a look first: the profile got worse (0.33 to 0.62 ms for the marks).
- One tooltip timer that moves with a held key: within the noise, and a timer that asks the clock never ends under fake
  timers.

## What is left

About 1.3 ms at 4x over the floor in the calm run comes in small parts, none above 0.3 ms: the marks on two rows, the key's
context, the lookup of the next row, listeners. The next step would be a shorter way for a plain arrow key, which would
repeat rules of the key map. It is not worth that yet.
