# bmesh: what is left to do

State of 2026-12-23. This page replaces the earlier plans: it holds the open work, the rules, the limits, the gates and the test IDs that are still open. What is built is described by the code, `docs/adr`, the docs site and the changesets.

## 1. Where it stands

Nothing was published yet and nobody uses bmesh: what is built here is the first version. Older pages and comments call it "v2" and an earlier state of the code "v1"; both names go (5.4, item 6).

**The goal now is that the grid works.** No release work before the features work: publishing, the version number and the npm name wait.

| Part                                                         | State                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------- |
| Lifecycle, fetching without surprises, request scheduler     | done                                                          |
| Core split into modules                                      | done; two structural points in section 9                      |
| Rendering, keyboard, composition                             | done                                                          |
| Groups and child rows                                        | done                                                          |
| Selection, checkbox column, ranges                           | done                                                          |
| Search, filters, column values, totals                       | done                                                          |
| Saved views, linked tables, live data, copy, export, columns | done; one time limit waits for the quiet run (PF-PATCH)       |
| Reference pages: Items page and Close summary                | done; the time to open the Items page waits for the quiet run |
| Editing (a): cells                                           | done                                                          |
| Editing (b): new items and paste                             | done                                                          |
| Editing: a saved row goes to its place later                 | done; what is open is in section 5.1                          |
| Editing (c): row mode for form tables                        | **not started** (section 5.3)                                 |
| Release preparation                                          | packaging and CI done; the rest in section 5.4                |

## 2. How the work is done

**The first rule of this grid:** it never refreshes, reads or moves anything without a reason that can be named. A design is judged by that first, then by speed.

1. Commit on the work branch. Work branches may be pushed to the private repository as a backup. Pull requests, merging into main and publishing need the owner's yes.
2. Any single command that may run longer than 10 minutes needs the owner's yes first.
3. When a finding would change a decision (section 8), stop and ask the owner.
4. A deviation from this plan gets a number and a line in this file, with its reason. Never a silent one.
5. Each landing: Conventional Commits, tests and types green, a Changeset for a public change, an ADR or an amendment for a decision.
6. Report to the owner after each part, in plain words: what a user notices, what is open, and whether a decision is needed.
7. Never write a personal detail, a computer path or a company name into the repo.

**Since 2026-12-24 (the owner):** one review and one round of fixes for each part. More only when data can be lost or wrong rows are shown. A rare fault that loses no data goes on the list of section 5, and nobody works on it before the features are done. The order now: finish what is in work, row mode (5.3), the short rest of 5.4.

**A part goes this way:** an author builds it on a branch; another worker, who did not build it, reviews it and writes failing tests for what it finds; the author fixes; the coordinator reads the diff, runs all checks and new random seeds, and lands it. Every part so far had real faults that only the review found.

**A worker's brief** has: the goal, a time budget (30 minutes unless said otherwise), a stop point, focused tests only, commit early, no uncommitted work at the end, no workers of its own.

**Which model does what.** Model and effort are always named, never inherited.

| Work                                                                        | Model, effort                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------- |
| Find or count something that a search can check                             | Haiku, low                                              |
| Mechanical work with a result that can be checked                           | Haiku, medium                                           |
| Explain code, summarise research, build a well-specified slice, write tests | Sonnet, medium (high when long or tricky)               |
| Work over many files, hard bugs, plans                                      | Opus, medium (high when hard)                           |
| Review of a diff                                                            | Opus, medium (high for ordering, concurrency, security) |
| Judge a design or a plan on a short brief                                   | Fable, high; never as a worker                          |

Haiku never builds or reviews what matters.

**The council** is three strong models from two vendors at high effort, each asked on its own with the same paper. It decides limits and their prices. The paper gives measured numbers, the options and a proposal; the outcome is written down with what the paper had wrong.

## 3. Checks for a landing

Make the landing branch before merging into it, and land with `git merge --ff-only`. Chain commands with `&&`, so that nothing lands after a failed check.

```sh
bun run build:packages
bunx tsgo -p tsconfig.typecheck.json
bunx tsgo -p apps/docs/tsconfig.typecheck.json
bun run lint
bun perf/consumer-bundle.ts --json perf/results/consumer-bundle.json && bun perf/compare-perf.ts
bunx vitest run --shard=n/3 --maxWorkers=2            # n = 1..3, side by side
BMESH_BROWSER_PORT=4732n bunx playwright test --shard=n/4 --workers=2 --output=test-results/sn   # n = 1..4
```

Adapt the number of parts to the computer. Measure sizes with the Bun version that CI pins (1.5.0): 1.4.0 gives up to 0.9% more, which is over the limits. The full suites run once per landing, not per worker. Format only the files you changed (`bunx oxfmt <files>`).

**Random tests.** Run new seeds for what the landing touches; a seed that fails becomes a fixed test.

| Area                      | Command or variable                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Fetching and live data    | `SOAK_SEEDS=a-b bunx vitest run packages/core/src/fetch/soak.test.ts packages/core/src/live/in-memory-soak.test.ts` |
| Totals                    | `TOTALS_FROM`, `TOTALS_SEEDS`                                                                                       |
| Export                    | `BMESH_EXPORT_SEEDS`                                                                                                |
| New items                 | `BMESH_DRAFT_FROM`, `BMESH_DRAFT_RUNS`, `BMESH_DRAFT_TRACE=1`                                                       |
| Rows kept on top          | `BMESH_KEEP_FROM`, `BMESH_KEEP_RUNS`                                                                                |
| Cell editing              | `BMESH_EDIT_SEED`, `BMESH_EDIT_FROM`, `BMESH_EDIT_RUNS`, `BMESH_EDIT_TRACE=r1.amount`                               |
| The place of a flat list  | `BMESH_PLACE_SEED`, `BMESH_PLACE_FROM`, `BMESH_PLACE_RUNS`                                                          |
| Held rows (on its branch) | `BMESH_HELD_FROM`, `BMESH_HELD_RUNS`, `BMESH_HELD_KIND`                                                             |

**A test that fails under load** is repeated alone and under load before it is called flaky, and its page state is read: it may be a fault of the grid.

## 4. Limits and gates

`perf/budgets.ts` is the source; `perf/bundle-allowances.json` and `perf/bundle-baseline.json` hold the ceilings. **Nobody raises a limit to pass a build.** An overrun of more than 1 KB goes to the council.

### Sizes (gzip unless said otherwise)

| What                                                                       | Limit                                   |
| -------------------------------------------------------------------------- | --------------------------------------- |
| Typical grid                                                               | 112,556 B (now 111,759)                 |
| Core only                                                                  | 56,818 B (now 56,146)                    |
| Product page                                                               | 139,264 B (136 KB), final (now 138,171) |
| Column parts, over the product page                                        | 14,626 B                                |
| Checkbox column, **minified**                                              | 8,106 B                                 |
| Search / live updates / totals, **minified** (council of 2026-12-23)       | 9,795 / 19,325 / 11,968 B               |
| Opt-in parts, **minified**: block export, cell copy, open row, keep on top | 10,753 / 13,074 / 3,889 / 4,033 B       |
| Editing cells / new items (provisional)                                    | 26,604 / 18,140 B                       |

- **A build fails only when a size is more than 1 KB over its limit** (the owner, 2026-12-24). Up to there it is a warning, and nobody hunts for bytes because of it. Only the two tree-shaking canaries are exact.
- The room under the first two ceilings is for faults that users can see. No feature gets bytes there.
- A fix for such a fault is never made weaker to save bytes. If it does not fit, the council decides the same day. A debt it allows is written into the allowances, is at most 150 B in all, and no feature lands while one is open.
- An opt-in part may not grow by more than 3%.
- What only some grids use is an opt-in import; a flat grid does not grow by it.

### Times

These bind in a **quiet run** only: nothing else runs on the computer. `node perf/quiet/run.mjs before=<commit> now=HEAD`, then `bun perf/compare-perf.ts --quiet`. The times are at 4x processor throttle.

| Gate                                       | Limit                                                               | State                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Vertical scroll                            | p50 and p95 at most 1.75x the browser's own floor, no forced layout | with a pinned column: a limit from the release on                                 |
| Horizontal scroll                          | p95 10 ms                                                           | passed                                                                            |
| Focus move                                 | 3 ms                                                                | passed                                                                            |
| Selection                                  | 4 ms                                                                | measure again with the checkbox column                                            |
| Open a group with rows                     | 60 ms, and 1.15x the reference build                                | passed                                                                            |
| Mount                                      | 100 ms to the paint, 60 ms to the first rows (targets 60 and 45)    | Items page: to be judged                                                          |
| Live patches (PF-PATCH)                    | 4 ms at p95, flat and grouped                                       | **never judged**; then record it in `perf/baseline.json`                          |
| Keystroke in an editor (PF-TYPE)           | 2 ms                                                                | cell editor 1.5; field of a new item 3.4, over; to be judged again (5.4, item 16) |
| Paste of 500 rows by 10 columns (PF-PASTE) | one commit, 50 ms                                                   | one commit; the time was 97 ms, over, and is to be judged again (5.4, item 16)    |

A new computer needs its own first record; numbers from two computers are not compared.

### Counts, always binding

No request for a re-render, a resize, a column move or a selection; no duplicate request; exactly one request for a filter and a sort changed together; at most 6 requests for a jump; at most 10 for a refresh with 30 open groups; at most one React commit per scroll frame; at most 2,500 DOM nodes per grid; at most 40 MB per grid at the cache cap; no listener left after unmount.

## 5. The open work, in order

### 5.1 A saved row goes to its place later

**What the owner decided:** a row that was edited stays where it is until the grid has to load more rows. Then it goes to its real place.

**Done** (2026-12-23), after four reviews. **The design:** the loaded blocks are always the server's list, asked for in whole blocks. A held row is only a matter of how that list is shown. With live patches the server's steps for held rows are kept in order and applied before the page that needs them. Without live patches the blocks on screen are read again with the new rows and land together, all or none. A row that is being edited or saved is drawn beside its old neighbours. When a held row above the window goes, the scroll offset takes in its height.

**Open:**

1. Sizes: cells stand at 26,346 B gzip and 70,400 B minified, under the ceilings of the council of 26,604 and 71,234 B ([`cells-council.md`](./cells-council.md)). What is left is for the known faults only.
2. While pages that have landed wait for others that are on their way, nothing is published, also not the scroll offset (T-ED-29 seeds 9100204 and 80200104, T-ED-35 seeds 43000386 and 43000345: the test compares with an offset that the user has left). The rows of the new place come with the last page. Letting the offset through needs a few bytes in core.
3. Found by the last seeds of the hunt, and older than it (the same on the commit before it):
   - T-ED-29 seed 90400552: a row whose save is on its way, and does not change its place, is lost from the loaded rows when another row that moved pushes it over the edge of a page that is read again. It was not on screen. To keep every such row apart is not the answer: that opens gaps (T-ED-35 seeds 90200408 and 41000456).
   - T-ED-29 seed 90400679: after a scroll that loaded rows, all rows stand one place too far down while the page of a row that is edited above them is still to be read.
   - T-ED-35 seeds 90200452 and 120300527 (polled, a page is cut short): the user scrolls while pages wait, and then the first row moves by 3. It looks like item 2.
4. Older than this part and not looked into: soak 70003 (flat cursor), 70092 (deferred) and 410003 (deferred, cursor).
5. Seeds of the random test of cell editing that failed in the review of another part, and before it as well: 180000228, 180000615, 180001053, 180001278. Not looked into.
6. Found by the last review, none of them loses a value; the failing tests are on `review/held-rows-5`:
   - G01, to be fixed next: a row gets a new id while it is edited or saved, and another change has the list read before that is over. When the save is answered, the focus goes to the row below, and a screen reader hears that the row went to its place.
   - G02: in the same case a colleague's change of the same cell under the new id gives the editor no hint. G03: a delete under the new id is not said.
   - G04: in a list without a count, with pages of about 10 rows and a read-ahead smaller than the screen, a saved row among the last rows stops the read-ahead, and the user cannot scroll on.
   - A Refresh of the user waits while a page of a held read is not answered. A page that never answers needs a timeout of the adapter. To be documented, as is that a save after a new id goes out under the old one.
   - No random test checks for a place that stays blank with no error and no request.

**Limits that stay and are documented:**

- The scrollbar moves by one row height when a held row above leaves.
- With cursor pages a row that is being edited goes when rows load; with deferred live data it goes with the apply.
- A Shift range or a copy across a row that is being edited can leave it out.
- Without live patches, a saved row whose real place is in rows that were read before is missing there until those are read again: nobody says where it is (decided on 2026-12-23).

### 5.2 A second hunt for size in the editing sessions

The council asked for it before row mode. Go through the sessions branch by branch, **the session of new items first**, because row mode has a source of drafts as it has. Take out only what a test shows to be dead or double. A branch that a review brought stays, unless the test of that finding passes without it. An independent reviewer reads each removal. The new module of 5.1 (about 8.9 KB minified) is part of the hunt.

**Done for the session of new items** (2026-12-23): 1,712 B minified and 328 B gzip less, with the fixes of the review in it.

**Done for the session of cells and the module of 5.1** (2026-12-23): 2,140 B minified and 377 B gzip less. The minified size is the one to go by: gzip swings by 100 B with the order of the names. No branch of a review went. What is left is one rule each; more has to come out of what the feature promises.

### 5.3 Row mode of `@bmesh/editing`

The design is in [`row-mode.md`](./row-mode.md), the price and the council's decision in [`row-mode-council.md`](./row-mode-council.md): 16,400 B gzip, provisional. The split of the texts has landed, and the two trials are done: [`row-mode-trials.md`](./row-mode-trials.md) says what they change in the design. The owner has answered the questions of the design.

**What it is for:** a form that shows its lines in a grid. The form library (for example react-hook-form) owns the values and the validation; the grid shows them and edits a row as a whole.

- The values come from a `DraftSource`: `getRowIds`, `getRow`, `setField`, `validateRow` (false keeps the row open), optional `validateAll`, `getErrors(rowId)`, optional `getRootError`, `subscribe`, optional `subscribeRow`, `restoreRow(rowId, snapshot)`, optional `insert`, `duplicate`, `remove`, `isEmpty`, and `limits` with `min` and `max`. The first form of the type is in `packages/editing/src/types.ts`.
- Opening a row takes a snapshot and focuses its first editable field, unless told not to. Commit validates the whole row. Cancel puts the snapshot back.
- A row with an open editor is never unmounted, and keystrokes re-render their own field only.
- While an editor has the focus the grid handles Escape, Enter (not while composing) and Tab only.
- Values pass through untouched: exact decimals as text, dates without a time zone.
- An example with react-hook-form and a cross-row schema goes into `apps/examples`, with a docs page.

| Test    | What it shows                                                                     |
| ------- | --------------------------------------------------------------------------------- |
| T-ED-20 | Commit and cancel of a row                                                        |
| T-ED-21 | Add, duplicate and remove, within the minimum and the maximum                     |
| T-ED-22 | Rows that are there from the start open for editing, focus on the first field     |
| T-ED-23 | Rows with errors open again (`reopenInvalid`)                                     |
| T-ED-24 | Paste and CSV into the rows                                                       |
| T-ED-25 | Validation across rows, and an error of the whole form, through the source        |
| T-ED-26 | Automatic filling of the remaining amount, and fields that depend on others       |
| T-ED-27 | An editor for the whole row that loads its data, with ref, id and aria attributes |

T-ED-28 (exact decimals to 10 places, dates without a time zone) exists for cells; add the row case.

### 5.4 Before the release

| #   | Item                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Size | Needs the owner                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------- |
| 1   | Packages are published with ranges that npm can follow, not `workspace:*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | M    | done                             |
| 2   | CI has not seen this state: run every workflow after the first push, and set the limits for its computer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | M    | the push                         |
| 3   | The whole browser suite runs in CI                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | M    | done                             |
| 4   | The changeset step of CI has the history it needs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | S    | done                             |
| 5   | Version number, npm scope and first publish: **waits**, the owner decides when the features work. All lists name all 12 packages now                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | S    | later                            |
| 6   | Take "v2" and "v1" out of names and texts: `selection-v2.md`, `v2-query-contract.md`, docs pages, changesets, this file. No page on moving from an older version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | S    | no                               |
| 7   | The first examples of the READMEs compile, and a test keeps them so (2026-12-23)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | S    | done                             |
| 8   | The docs pages that had a note instead of content are written; their code blocks are compiled by the same test                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | M    | done                             |
| 9   | The two old guides are pointers to the docs pages now                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | M    | done                             |
| 10  | The exported names are on the docs pages (2026-12-23). 46 are left on the list, and no app needs them. To do when no other branch is open: 11 get a line in the docs, 15 are marked `@internal`, 20 leave the exports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | L    | no                               |
| 11  | `interaction.isRowLocked` works: **done** (2026-12-23), for cells and for row actions made with `unlessRowLocked`. Open: the contract of a bulk action lacks a result with `patches`, `failures` and `clearSelection`, and `selectionCount`, `precision` and `queryKey` in its context                                                                                                                                                                                                                                                                                                                                                                                                                                        | M    | the result of a bulk action: ask |
| 12  | The range filter of `@bmesh/base-ui`: **done** (2026-12-23). A start after its end is refused in words, one bound is an open range, and what the fields show is what filters (T-QS-12, T-QS-13, in Chromium and Firefox)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | S    | done                             |
| 13  | No `.gitattributes`. **Do this last**, when no other branch is open: it touches every file of a Windows checkout                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | S    | no                               |
| 14  | Reference pictures of the themes: those for Linux are older than this state, those for macOS do not exist                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | M    | **yes**, accept the looks        |
| 15  | The quiet run (section 4): live patches, selection, scroll with a pinned column, mount of the Items page, and paired traces of the bare grid before and after the late menus                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | M    | the computer                     |
| 16  | **PF-TYPE and PF-PASTE**, first measured over their limits (3.4 ms, and 97 ms with 3 commits). A paste is **one commit** now, and so are items that an app adds in one task. On a faster computer that was in use (2026-12-23, 4x throttle, medians of 7): a key 1.1 ms before and after, of 2; a paste 28 ms before and 21 after, of 50. A key gained nothing: most of it is React, which alone takes half. **`ScriptDuration`, which the 50 ms are measured with, leaves out the microtasks in which React draws a paste**: the main thread is busy for about 115 ms (144 before), of which plain React with the same fields takes 71. Left: judge both in the quiet run; then the council says what the 50 ms are to cover | M    | the quiet run, then the council  |
| 17  | A licence file in each package                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | S    | done                             |
| 18  | The install test uses every entry of every package                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | S    | done                             |
| 19  | Peer ranges instead of `*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | S    | done                             |
| 20  | ADRs 0003, 0007, 0008 and 0013 have a dated note, 0028 points to `perf/budgets.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | S    | done                             |
| 21  | Safari: **decided**, no tests for it and no promise. Checked: no page names it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | M    | done                             |
| 22  | The check for fixed English covers every package, and its two known faults are **done** (2026-12-23): `grid.yes` and `grid.no` in the editors, `bmesh.header.dropRefused` for the refused drop of a column. One text stays on its allow-list, with its reason                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | S    | done                             |
| 23  | The release gate without its last step passes on macOS. 143 advisories of dependencies are 36 now, most of them of this repository only; `exceljs` brings two that are not reachable here. All 37,386 links of the docs site work (2026-12-23)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | S    | done; `buffers`: question 5      |

**Not proven yet about what is done:** no workflow has run on GitHub since the change (the number of parts is an estimate, and a job for the theme pictures uploads new ones without failing the run); the real `npm publish` with trusted publishing; the install test on Linux and macOS. `docs/RELEASING.md` has the reason for each version range.

### 5.5 Faults that are known and open

The owner wants these fixed before the rest of 5.4 (2026-12-23).

| What                                                                                                                                                                                                                                                                                                                                                                                                             | How to see it                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| A cell range of which a corner moves to another open group, or to another place of a flat list, by a live change (without `deferredLive()`): the range goes on to it, over rows that nobody picked. **To decide:** a live value does not end a range by the documentation, and rows between other corners do. With `deferredLive()` the apply ends it. A field that is only summed must not end it at every tick | T-EX-30 in `cell-range.test.ts` says what happens now                                                               |
| With `deferredLive()` and cursor pages, `refresh()` or an apply leaves the list marked when a late request of a sort that was taken back changes the view of the adapter while the pages are read: the cursor is outdated. ADR-0024 allows the mark; the soak expects none after a refresh                                                                                                                       | `SOAK_SEEDS=170137-170137`, `170226`, `300618`, `530073` and `90000020`, `live/in-memory-soak.test.ts`, `-t cursor` |
| With `deferredLive()` and no count, after a sort that was taken back: one row less on screen than fits, until the next scroll. Such a view is as long as what was read, so nothing on screen says that more follows                                                                                                                                                                                              | `SOAK_SEEDS=80000194-80000194`, `fetch/soak.test.ts`, "deferred: flat offset, no count"                             |
| An approximate count that is too low, with patches that come late: "about 130 rows" while 131 are loaded. Not looked into; older than the fixes of live data                                                                                                                                                                                                                                                     | `SOAK_SEEDS=530054-530054`, `fetch/soak.test.ts`, "flat offset, late patches, approximate count, too low"           |
| A `cell-update` that gives a new id to a ticked row that was never loaded: nothing tells that it is the id, so its mark stays under the old one, and the next row with that id has it. A `row-update` drops it                                                                                                                                                                                                   | "a row that is not loaded and ticked" in `new-row-id.test.ts`, marked as failing                                    |

Found on 2026-12-23, also open:

- A composition (IME) in a cell can still break in one rare case: a live change sends its row, while it is out of sight, to the other side of the window, and the user then scrolls there step by step.
- A plain element that has the focus in a detail row loses Enter, Space, Home and the arrows to the grid. `data-bmesh-interactive` on it avoids that. No test yet.

Found while the docs were written, **fixed** on 2026-12-23, with what two reviews found in the fixes: a bulk action with `requiresConfirm` asks; a `date` column shows text; `useUrlState` says the whole of what it writes, for the page of the grid only; no adapter leaves out a part of a query, and errors, timeouts and timers are told apart and ended; the i18next bridge translates the finance texts and keeps those of the app; the context menu follows `contextMenuSelection`; a state opens its groups together with another grouping.

The same day: a flat list shifted by one row when a colleague inserted a row above, or moved one in (INV-24). It goes by the most common shift of the rows on screen now (ADR-0019, T-VZ-12, T-VZ-14).

Left of them:

- **The in-memory adapter does not agree with a date cell that has a time.** A row that shows 3/5 is not found by "equals 3/5" and falls out of "up to 3/5"; texts with different offsets sort as text; a `Date` never matches a day filter. The rule: a day filter is about the day that the cell shows, an order of moments is an order of moments. The smallest form that was found costs a typical grid 118 B gzip (the filter alone 68, the order alone 92), over the 60 B that it had together with the time zone names. It would still not know the `dateFormat.timeZone` of the column, which only the view has. Until then `filterValue` and `sortValue` of the column do it ([value model](../../apps/docs/src/content/docs/value-model-and-money.md)). Two tests marked `it.fails` in `in-memory-adapter.test.ts` show it, and tell when it holds.
- `InMemoryAdapter` ignores the `params` of a query without a word (INV-5).
- A saved view has no place for its open groups: a question of its format.

The tests that failed now and then on a busy computer wait for their result now; each time the test was at fault, not the grid.

## 6. Open test IDs

| ID                          | State                                                    |
| --------------------------- | -------------------------------------------------------- |
| T-ED-20 to T-ED-27          | row mode, 5.3                                            |
| T-ED-31, -33, -35, -36, -37 | on the branch of 5.1; -35 has the open seeds             |
| T-SL-24, -25, -33           | the contract of a bulk action, 5.4 item 11               |
| T-PF-01, -03, -04, -05      | only check that another file names the metric            |
| T-CP-10                     | tests the long press; the double tap to edit has no test |

## 7. Can wait

- Select-all during a search that the server runs takes the loaded rows only. `search` and `params` of a selection scope are reserved, and refused with a reason.
- The minus sign in the Close summary is a hyphen; core has `formatMoney` for it now. The progress cells of the finance package have a catalogue of their own (two TODOs in `progress/`).
- The check of the churn warning (TODO in `fetch-determinism.test.tsx`).
- The words of the filter button, and the line at columns pinned to the end, differ from the design.
- 134 changesets make a poor changelog: write a summary at its top.
- `Query.projection` is in the contract and never sent.
- Hidden grids of the Items page still cost 1 to 1.6 ms.

## 8. Decisions that hold

Change one only with the owner.

- **Rendering.** DOM and TypeScript: no WASM, canvas or workers. No component gets the whole snapshot. Rows are keyed by id; a scroll makes at most one commit per frame.
- **Lifecycle.** A grid is rebuilt only for a new `gridKey`. A new adapter is swapped in place.
- **Fetching.** Whole blocks aligned to the page of the adapter, at most 100 blocks per grid, 10 rows of overscan. One request scheduler, owned by the app.
- **Groups.** Defaults per level plus exceptions; exceptions survive refresh and eviction.
- **Selection.** A base, rules per group and exceptions per id, with a scope. Selection is an option of the grid. The checkbox options are on the column.
- **Order.** The server decides it. Only rows kept on top and new items stand outside of it. Nulls are last.
- **Live data.** `apply` or deferred. In a grouped view, a change of a field that the view does not name reads nothing; any other reads the groups at once and then once a second at most.
- **Editing.** An opt-in package with cells, new items and rows as separate entries. New items stand in a fixed strip between the header and the rows. Only Enter, Tab, a press elsewhere or a picked option sends a value.
- **Views.** The app owns storage and its controls, bmesh the model and the token. Saved views are opt-in.
- **Totals.** Values come from the adapter; money never passes through floating point.
- **Page layout.** bmesh knows nothing of layouts; several grids are linked through helpers over the public API.
- **Output.** Copy and export write real values, with a guard against formulas in text.

## 9. Structure

`create-grid.ts` has grown past the 400 lines that were wanted (688). Either split it or drop the number; it changes nothing for users.

## 10. Rules that no change may break

The code and tests name these as `INV-n`; `scripts/lint/check-invariants.ts` guards their tests.

| ID     | Rule                                                                                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| INV-1  | A request is sent only for a reason of the closed list in `FetchReason`. Re-renders, new callbacks, column width, order, pins, density, language, selection, focus and popovers never read rows. |
| INV-2  | The api object stays the same for a `gridKey`. Building it has no side effects. StrictMode sends one request. No state throws.                                                                   |
| INV-3  | An answer counts only while its query, scope, block and epoch still match.                                                                                                                       |
| INV-4  | Nothing is cut without saying so.                                                                                                                                                                |
| INV-5  | A filter that an adapter cannot send is refused before the request, and a view that loses one says so.                                                                                           |
| INV-6  | Toggling an id changes that id only. The filter of a selection picks exactly the rows that show as selected.                                                                                     |
| INV-7  | A count says "exact" only when it is.                                                                                                                                                            |
| INV-8  | Eviction never closes a group, changes the selection or drops a focused, open, edited, new or kept row.                                                                                          |
| INV-9  | The render limits of section 4 hold: no commit within the same window, at most 2 cells for a focus move, only the editor for a keystroke.                                                        |
| INV-10 | Money is added as decimal text or whole minor units.                                                                                                                                             |
| INV-11 | Changes of the view alone never read.                                                                                                                                                            |
| INV-12 | The grid is one tab stop, and the focus always lands on a defined cell.                                                                                                                          |
| INV-13 | After unmount nothing is left: no listener, timer or request. No `window` at module scope.                                                                                                       |
| INV-14 | An abort is not an error; a timeout is one that can be retried.                                                                                                                                  |
| INV-15 | An error belongs to its block or group.                                                                                                                                                          |
| INV-16 | A group with no rows is not shown.                                                                                                                                                               |
| INV-17 | The grid never reorders rows by itself because a value changed.                                                                                                                                  |
| INV-18 | New items are in no query, selection, count, total or export.                                                                                                                                    |
| INV-19 | Opened and closed groups survive refresh and eviction.                                                                                                                                           |
| INV-20 | A row with an open editor is never unmounted; what the user typed survives refetch, patch and move.                                                                                              |
| INV-21 | Copy and CSV hold real values; only text gets the guard against formulas.                                                                                                                        |
| INV-22 | The path of a group, sent back to the server, gives that group's rows.                                                                                                                           |
| INV-23 | No control is offered that the adapter cannot honour.                                                                                                                                            |
| INV-24 | What is on screen keeps its place in pixels when something above it changes.                                                                                                                     |

Other labels in comments (`D-`, `E-`, `R-`, `OD-`, `DV-` with a number) come from the earlier plans. They are names only; the comment beside each says what matters.

## 11. Questions for the owner

1. The result of a bulk action (`patches`, `failures`, `clearSelection`): build it, or take it out?
2. The new looks of the themes: accept them when the pictures are made again?
3. A cell range when live data moves the row of a corner somewhere else: end the range (proposed), or stretch it over all rows between, as today?
4. **Answered on 2026-12-24:** an open row may leave the page while it is scrolled out of view (what was typed stays, a field without the focus may lose its undo history), and each key may go to the form.
5. `exceljs`, which an app installs for the Excel export, brings the package `buffers` 0.1.1, which states no licence. Is that acceptable for a release?

## 12. What demanding users and servers ask of it

Real finance products were the measure while it was built, and these are the demands that they made. They are a way to check the library, not its purpose: bmesh is a general grid. Nothing here may put a special case for one product into core; a demand is met by the contract of the adapter, an option or a package of its own. Use the list for reviews, fixtures and reference pages.

**Servers**

- Pages are small, 50 rows for example, and a request for more is refused or cut. Lists have 100,000 to a million rows.
- Group rows come with a count, and sometimes as an entry that only says "nothing here": it is never drawn, but it keeps its offset.
- The key of a group comes back in another form than the filter wants: `"true"` as text, an enum as a number, an empty id for "none", `null`.
- One product has servers with different filter dialects. What a dialect cannot say is refused before the request, never left out.
- A group can bring figures of its own, such as a difference per currency and side.
- A request takes a limited number of ids. A selection of everything, or of whole groups, goes as a filter with exceptions.
- An export can be a job that ends later, without a file in the answer. Totals may be missing.
- A push can say only "something changed". Pushes come late, twice, and in another order than the answers.
- An error has a status and a body of the server's own; a missing right, an ended session, a refused value and a fault are told apart.

**Users**

- They work for hours in one list, and lose trust when it moves, reloads or counts differently without a reason.
- They compare two lists: next to each other, below each other, or as one. Columns and the sideways scroll are linked, filters and selections are not.
- They tick across groups and pages, then act on all of it, and expect the count, the act and the export to agree.
- They see amounts in several currencies on one page, exact to 10 decimals, and dates that have no time zone.
- They save views, share them, and open views from before a column was renamed.
- They copy to and from a spreadsheet, thousands of rows at a time.
- Some rows are locked, some acts need a right, and the grid says why.
- They use the keyboard, and some a screen reader.
