# Paper for the council: the price of row mode

**Decided on 2026-12-23; the outcome is at the end.** The text up to there is what the council read.

2026-12-23. Asked: a size ceiling for row mode of `@bmesh/editing`, before it is built. The design is in [`row-mode.md`](./row-mode.md); this page stands on its own.

## What it is

bmesh is a data grid library. `@bmesh/editing` is an optional package that can edit single cells and create new items. Row mode is its third part: a form shows its lines in a grid and edits a line as a whole. The form library has the values and the rules. Row mode opens, checks, commits and cancels a line, adds, duplicates and removes lines, takes a paste from a sheet, and shows errors.

Two conditions: an app that uses only cells or new items does not pay for it, and a grid without editing does not grow.

## What was measured

A throwaway spike with a real form (react-hook-form 7.94). Method: the published build of each package, one small app per scenario, bundled with Bun 1.5.0 (minified, tree-shaken, production, React left out), gzip level 9. Each number is the app less the same app with a plain grid (112.5 KB gzip, in thousands of bytes). The form library is not in it.

| Bytes over a plain grid | Minified   | Gzip       | Ceiling today                         |
| ----------------------- | ---------- | ---------- | ------------------------------------- |
| **Rows, the spike**     | **35,555** | **13,203** | none                                  |
| Cells                   | 66,862     | 24,629     | 23,330 (over; known, being worked on) |
| New items               | 47,804     | 17,452     | 18,140                                |
| Cells and new items     | 105,730    | 37,771     | reported                              |
| All three               | 123,464    | 43,016     | none                                  |

- **Rows for an app that has cells and new items already: 5,245 B gzip.** Half of the 35.6 KB are parts that it shares with the others.
- **Nobody else pays.** Before and after the spike, on the work branch: the plain grid, core alone, cells, new items and both together have the same minified size to the byte. Gzip moved by at most 22 B, because names in the file changed.
- The numbers of the table are from the branch `feat/held-rows`, where each mode carries only its own texts. On the work branch as it is today the spike costs 15,280 B: all texts of the package come along. The ceiling below assumes that this split has landed.
- The tip of that branch did not build. One missing function was put back in a copy to measure; it is not part of row mode. The number of the cells may be a few bytes off because of it.

**Renders.** 200 open lines, 30 of them drawn, and again with all 200 drawn: each key rendered one field, and the grid published nothing. This was a test without a real browser, so it counts renders and says nothing about time.

## The estimate

**14,500 to 16,400 B gzip when it is done and reviewed; most likely about 15,400.**

It rests on the spike's own code, 17.6 KB minified, and on how much the other parts grew from their first version until after their reviews:

| Part                            | Growth          |
| ------------------------------- | --------------- |
| Session of new items            | 1.05x           |
| Strip and elements of new items | 1.04x and 1.46x |
| Placing the cell editor         | 1.35x           |
| Session of cells                | 2.2x            |

The session of the new items came into the history almost finished, so its 1.05x proves little. The range takes 1.25x to 1.6x, at 0.30 B gzip per minified byte, which is what row mode's own code measured. The spike leaves out known work: scrolling to hidden columns, placing messages, rescuing the focus, locked lines, marks on closed lines, a change of adapter or locale, options that change, batches, its texts.

## Options

| Option                                     | Size                                       | What it means                                                                                                                                                  |
| ------------------------------------------ | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. All of it, paste included**           | 14,500 to 16,400                           | One thing to import. A small form that never sees a paste carries about 2.1 KB for it                                                                          |
| **B. Paste as an extra import**            | 12,400 to 14,300, and about 2.1 KB with it | Smaller for simple forms. An app that forgets it gets a whole sheet in one field, and nothing says why. New items have paste built in, so the two would differ |
| **C. Lines in the strip of the new items** | 17,452 before the first line of new code   | Reuses the most. But the strip takes at most half of the grid's height and is not virtual, and its lines cannot be selected or copied like rows                |

The editor for a whole row costs about 0.3 KB; making it optional is not worth an import.

## Proposal

1. **Option A.**
2. **A provisional ceiling of 16,400 B gzip** for rows over the plain grid (`u-editing-rows`).
3. When it lands and is reviewed: its real size plus 3%, if that is lower. Growth after that is held as for the other parts, at 3% minified.
4. The price beside cells and new items (`u-editing-all` less `u-editing-both`) is reported. Expected: 6,500 to 8,400 B.
5. If it passes 16,400 B, no fix is made weaker for it. It comes back here with the list of what the bytes are for.

## What would make the estimate wrong

- **Checks that take time.** The session of cells grew 2.2x because of answers that come late or out of order. Row mode sends nothing to a server, but a form may check a line asynchronously. If that turns out as hard, the size goes to about 19,500 B.
- **The split of the texts does not land**: about 2,100 B more.
- **The second hunt for size** (section 5.2 of the plan) may shrink the shared parts: less.
- **Wider wishes**, such as sorting or filtering the lines of a form: not in the estimate.
- **Speed.** The field is the one of the new items, which took 3.4 ms per key against a limit of 2 ms, measured once. Row mode inherits that until it is fixed, and the fix may cost or save bytes.

## Questions to the council

1. Option A or B?
2. Is 16,400 B right as a provisional ceiling, and is the later rule (real size plus 3%) right?
3. Should the price beside the other modes have a ceiling too, or is a report enough?

## Outcome

Three models from two vendors, each asked alone with this paper.

| Question               | Decided                                                                                                 | Votes                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Paste                  | **Option A**, built in: a forgotten import would put a whole sheet into one field without a word        | 3 of 3                                   |
| Provisional ceiling    | **16,400 B gzip** over the plain grid                                                                   | 2 of 3; one asked for 17,500             |
| Later                  | The real size plus 3%, if that is lower, taken after the review, the browser tests and the random tests | 3 of 3                                   |
| Beside the other modes | Reported; **above 8,400 B it has to be explained to the council**                                       | 2 for a report, 1 for a ceiling of 8,400 |

Two conditions: building starts only after the split of the texts has landed, and the spike is measured again then, on a branch that builds.

**What the paper had wrong, or left out**

- The spike is a fair basis for the size, not for correctness. It counts an answer of a check as valid when the row is still open, also when the user typed in the meantime: an old "valid" closes the row over a value that nobody checked. `validateAll` does the same for all rows. All three named late checks as a risk, two as the largest.
- The growth table left out `cell-editing.tsx` (1.53x), and 1.6x is nearer to the middle than to the top.
- The CSV reader (about 300 B) is not in the range.
- Renders were counted for keys only. In the spike a scroll with open rows can cause a second commit in a frame, and elements of open rows are never dropped: no count of nodes or memory was given.

**To learn before the mode is built**

1. The session alone, without any UI, under a random test: a source that answers late, and typing, cancelling, removing, reopening, adding and submitting during a check.
2. The spike in a real browser: 200 open rows of 10 columns, wheel down and back with the focus in a field. Commits per frame, nodes, memory, and whether focus, caret and composition survive.
