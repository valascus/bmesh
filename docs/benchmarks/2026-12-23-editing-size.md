# The size of `@bmesh/editing`, part by part

For council v2-budgets (r9, Y3), which asked for the parts and for a search for savings. ADR-0028 caps the package at 14 KB gzip on top of a typical grid.
Measured with `bun perf/consumer-bundle.ts --editing`: `a-typical` with cell editing, with creating items, and with both; the size is the difference to `a-typical`. CSS is not counted.

## In all (gzip bytes)

|                             | Cells  | New items | Both   |
| --------------------------- | ------ | --------- | ------ |
| Before (`2c6d2c9c`)         | 22,268 | 19,499    | 34,861 |
| With the place of held rows | 25,092 | 19,593    | 37,606 |
| After the savings below     | 22,650 | 17,612    | 35,784 |
| Held rows built anew        | 24,508 | 17,534    | 37,663 |

Up to the third row `b-core-only` (56,357) and `a-typical` (111,893) are the same to the byte. The fourth is on another tree, with 56,569 and 112,546: 1 and 16 bytes over what the council allows (56,568 and 112,530).
The 15.9 KB for creating alone that r9 had is not from these scenarios: here `DraftBand`, `useDraftSession` and what they take of core are in.

## By module (minified bytes)

Gzip cannot be told for one module of a bundle. 1,000 minified bytes are about 370 gzipped.

| Part                                                     | Modules                                                          | Cells  | New items | Both   |
| -------------------------------------------------------- | ---------------------------------------------------------------- | ------ | --------- | ------ |
| Cell session                                             | `cell-session`                                                   | 27,445 | 180       | 27,444 |
| Row ledger (what the server has)                         | `row-ledger`                                                     | 3,460  | –         | 3,460  |
| Held rows and the wrapped adapter                        | `held-rows`, `edit-channel`                                      | 5,166  | –         | 5,173  |
| Cells in React                                           | `cell-surface`, `cell-editing`, `use-cell-editing`               | 13,457 | –         | 13,493 |
| Draft session and store                                  | `draft-session`, `draft-store`, `draft-desk`                     | –      | 20,473    | 20,612 |
| The band                                                 | `draft-band`, `draft-host`, `draft-field`, `use-draft-session`   | –      | 12,619    | 12,619 |
| Paste                                                    | `paste`, core `copied-text`                                      | –      | 3,049     | 3,049  |
| Values: editors by type, normalisers, locale, validators | `cell-values`, `normalise`, `locale`, `validators`, core `money` | 7,058  | 7,487     | 7,487  |
| Texts                                                    | core `messages`, `messages`                                      | 1,763  | 3,336     | 4,064  |
| The message below a cell or a field                      | `message-tip`                                                    | 555    | 555       | 555    |
| The seams of the core, when they are used                | core `edit-seams` and others                                     | 2,681  | 230       | 2,792  |

## What was saved

| Saving                                                                                                                                                               | Cells  | New items | Both   | Why it is safe                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Each mode bundles its own texts, not the catalog of all packages (10 KB)                                                                                             | −2,433 | −1,660    | −1,692 | The catalog, its order and the overrides are the same. The type of each function has the keys of its own part, so a text that is not there does not compile. `unused-parts.test.ts` guards it. |
| Once instead of twice: header, column and texts of a session; the message below a cell or field; the visible columns; `sameValue`, which is core's `deepValueEquals` | −84    | −321      | −241   | The same code, moved. `deepValueEquals` differs in one point: the numbers 0 and −0 are equal, and were a change before.                                                                        |

Corners of the held rows that the random test found after that took 75 bytes in cells and 111 in both.

## What was looked at and stays

- **The branches of the cell session, the row ledger and the draft session.** Not gone through one by one. They came with the findings of seven reviews (DV-12-16 to DV-12-29), and taking one out needs its test and its commit read first. This is where most of the bytes are; the search was for what is there twice, what core has, and what a page bundles without using it.
- **Paste** (about 1.1 KB gzip with `copied-text`): could be an import of its own. But `DraftBand` takes pastes by itself, as R-PRO-16 asks, and that would become an option that a page can forget.
- **The normalisers of dates** (an estimate: 0.5 KB): a page without date columns has them. Leaving them out needs an `editors` option by type, which is a change of the documented API.
- **Held rows** (2.8 KB, the difference of the commit that built them): only `afterEdit: "move"` does without them, and `hold` is the default.

## What cap is right

14 KB was set before the package was built. It is not reached by savings: cell editing without its React part is 17 KB already, and what is in it is mostly rules for saves, late answers and live changes.
A cap for both modes together says little, because hardly a page has more than it needs: they are separate imports. Proposal, each on `a-typical`, with the same 3% as for the column parts (r9, Y3):

| Scenario          | Now    | Cap      |
| ----------------- | ------ | -------- |
| `u-editing-cells` | 22,650 | 23,330   |
| `u-editing-items` | 17,612 | 18,140   |
| `u-editing-both`  | 35,784 | reported |

Council r10 (Z3) set 23,330 B for cells and 18,140 B for new items as provisional ceilings; `PF-BUNDLE-EDITING` holds them, and holds the minified size to 3% over 66,538 and 47,768 B.

**Cells are 1,178 B over their ceiling.** An independent review showed that the first build of the held rows lost rows without live patches. The new one is larger: `held-rows` has about 8,900 minified bytes and `edit-channel` 2,300, where both had 5,166. The table by module above is from before that.
