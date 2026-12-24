# Paper for the council: the size of cell editing, and how parts are measured

**Decided on 2026-12-23; the outcome is at the end.** The text up to there is what the council read.

2026-12-23. Two questions. This page stands on its own; the details are in section 5.1, 5.2 and 4 of [`v2-remaining-work.md`](./v2-remaining-work.md) and in [ADR-0025](../adr/0025-editing-seams-and-the-editing-package.md).

## 1. Cell editing is over its ceiling

`@bmesh/editing` is an optional package. An app that does not edit pays nothing for it. All sizes are with Bun 1.5.0, minified, production, over the same page without editing.

|                                                       | Minified | Gzip   |
| ----------------------------------------------------- | -------- | ------ |
| Ceiling for cells since council r10, provisional      | 68,534   | 23,330 |
| Cells without the held rows, on the work branch       | 55,546   | 20,142 |
| Cells with the held rows, before the hunt             | 71,271   | 26,221 |
| **Cells with the held rows, now**                     | 69,160   | 25,830 |
| New items, for comparison (ceiling 49,201 and 18,140) | 46,732   | 17,408 |

**What is new since the ceiling was set.** The owner decided that a row that was edited stays where it is until the grid has to load more rows, and then goes to its real place. That needs a module of its own ("held rows"). Three independent reviews found that its first forms lost rows, showed old values without a mark, or took away the row that a user was editing. Each finding is fixed and has a test; each fix cost bytes.

**The hunt.** The council asked for one before it looks at the size again. It took out 2,140 B minified: work done twice, notes that said the same, paths that nobody took. No branch that a review had brought went out. What is left, about:

| Part                      | Minified | Gzip  | What a user gets                                                               |
| ------------------------- | -------- | ----- | ------------------------------------------------------------------------------ |
| Session of cells          | 25,400   | 9,400 | Saving, trying again, conflicts, values in doubt, a failed save that is undone |
| Cells in React            | 13,300   | 4,900 | Editors, focus, keyboard, input methods, the marks for a screen reader         |
| Held rows                 | 11,800   | 4,700 | A saved row stays in its place until rows load; nothing on screen jumps        |
| Values                    | 7,500    | 2,750 | Exact amounts, and dates in the user's language                                |
| Row ledger                | 3,400    | 1,300 | An old answer never replaces a newer value                                     |
| Seams, texts, the adapter | 7,500    | 2,750 | Edited rows stay loaded and on the page; messages; saved rows reach the list   |

**Options**

| Option                                     | Cells, gzip      | What it means                                                                                                                                            |
| ------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. A new ceiling: the size now plus 3%** | 26,605 at most   | Everything stays as it is. 71,235 B minified holds the growth                                                                                            |
| **B. Held rows as an import of their own** | 21,000 or 25,800 | A page that wants a saved row to move at once saves 4.7 KB. But staying is the default that the owner chose, and a page that forgets the import loses it |
| **C. No held rows**                        | 21,000           | Takes the decision of the owner back                                                                                                                     |

**Proposal: A.** An app of this kind edits all day; 2.5 KB once is less than one row that jumps away under the user's hands. B stays possible later, without a change for those who use the default.

**Known and open there,** all rare: a row that is being saved off screen can drop out of the loaded rows when another one pushes it over the edge of a page; the scroll offset is published late while several pages land. They are in the plan, and their fixes may cost some of the 3%.

## 2. Parts of the product page are measured by a number that moves by itself

Search, live updates, totals and the checkbox column have ceilings in gzip: the page with the part less the page without it. That difference moves with things that have nothing to do with the part, because the minifier gives other names and the compression finds other repeats.

|                                            | Minified | Gzip  | Ceiling |
| ------------------------------------------ | -------- | ----- | ------- |
| Live updates, on the work branch           | 18,759   | 7,351 | 7,383   |
| Live updates, with the held rows merged in | 18,763   | 7,397 | 7,383   |

Nobody touched live updates: 4 B more minified, 46 B more gzip, and the build fails. On 2026-12-23 alone it happened with three parts: live updates, the checkbox column and the column parts. The optional parts (export, copy, open row, keep on top) had the same problem; council r9 holds them by their **minified** size plus 3%.

**Proposal:** the same rule for these four parts. The minified size of today plus 3% binds, and the gzip figure is reported. The ceilings of whole pages (typical grid, core, product page, column parts) stay in gzip and do not change.

| Part            | Minified now | Plus 3% |
| --------------- | ------------ | ------- |
| Search          | 9,510        | 9,795   |
| Live updates    | 18,763       | 19,325  |
| Totals          | 11,620       | 11,968  |
| Checkbox column | 7,870        | 8,106   |

## Questions to the council

1. A, B or C? If A: are 26,605 B gzip and 71,235 B minified right?
2. Are the four parts to be held by their minified size plus 3%? What would that let through that the gzip figure would have caught?
3. What does this paper have wrong, or leave out?

## Outcome

Three models from two vendors, each asked alone with this paper.

| Question               | Decided                                                                                                                                                                                       | Votes                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Cells                  | **Option A.** The ceilings are the size in this paper plus 3%, rounded down: 26,604 B gzip and 71,234 B minified, provisional. The 3% is for the known faults, not for features               | 3 of 3                                                                               |
| New items              | Their ceilings stay                                                                                                                                                                           | 1 for staying, 1 for lowering them to 3% over today, 1 said nothing                  |
| Four parts of the page | **Minified plus 3% binds.** The gzip size may be 180 B over the old ceiling, which is the most that was seen to move without a cause; beyond that the build fails and the council looks at it | 3 of 3 for minified; 1 for such a second limit, 1 for a warning, 1 for a report only |

**What the paper had wrong, or left out**

- **The price.** Held rows cost 13,614 B minified and 5,688 B gzip in all (cells with them less cells without). 4,700 B is their module alone, and "2.5 KB" is only what is over the old ceiling. That ceiling was measured with a first, smaller form of them.
- **Option C** is not 21,000 B but what the work branch had before: 20,142 B.
- **Who pays for nothing:** grouped views, `afterEdit: "move"` and waiting live changes do not use held rows, and carry them. If that is ever to change: the default entry keeps them, and a leaner one is offered beside it, so that nobody can forget an import.
- **"Nothing on screen jumps"** is too much: the plan lists rare cases in which it does.
- **The scroll offset that is published late** needs bytes in core, which are not part of the 3%.
- **The column parts** are the difference of two pages as well. They stay in gzip while they have room (about 400 B).

**A smaller design?** Two members named the same one: when held rows go, drop every block that the read did not cover, and load it again on a scroll. Their guess is 1.8 to 3 KB minified. It costs requests and placeholders on the way back, and the first rule of this grid is not to read without a reason. Not taken.

**At the landing.** One more review found a request that was repeated in every frame while the server failed, and random tests with failing reads found four more faults. Their fixes cost 516 B gzip and 1,240 B minified. The ceilings were not moved for them: cells stand at 26,346 and 70,400 B, and about a third of the 3% is left.
