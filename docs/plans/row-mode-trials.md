# Two trials before row mode is built

2026-12-23, for section 5.3 of [`v2-remaining-work.md`](./v2-remaining-work.md); the design is [`row-mode.md`](./row-mode.md). Both used the throwaway spike.

**In short.** Late checks cost 0.35 KB, not 2.2 times the size. The way in which the spike draws its fields has to change; then all counts hold. A scroll with open rows still takes about four times as long as one without. The ceiling of 16,400 B holds.

## 1. Checks that answer late

The session without a screen, over a form whose checks answer late, in any order, never, or with an exception: 30 random acts per sequence, compared after each with a model that knows nothing of the session. The spike failed nearly every sequence. The shortest ones:

| What happens                                     | The spike                          |
| ------------------------------------------------ | ---------------------------------- |
| Enter, type "bad", the old "valid" arrives       | The row closes over "bad"          |
| Submit, empty the name, the old "valid" arrives  | `validateAll` says true            |
| Enter, no answer, type, Enter                    | "Busy" for ever; only Escape helps |
| Enter in row 1, type in row 2, "invalid" arrives | The focus jumps to row 1           |
| The check throws                                 | Unhandled; the row says nothing    |
| "12x" is refused, then the form writes 5         | The error stays beside the 5       |
| Submit; a closed row breaks a rule of a column   | True: only open rows are asked     |

Three ways pass 21,000 sequences each (the first one 42,000):

| Way                                           | Minified | Gzip   | What the user feels                                                 |
| --------------------------------------------- | -------- | ------ | ------------------------------------------------------------------- |
| The spike, for comparison                     | 35,547   | 13,207 |                                                                     |
| **Is the line still the same object?**        | 36,262   | 13,554 | Types on; that ends the check, and Enter asks again                 |
| The same, and the row is locked for the check | 36,285   | 13,541 | Keys during a check are lost; without an answer only Escape unlocks |
| Revisions counted per row and for the form    | 36,584   | 13,563 | As the first, but it looks at every line on each key                |

**Recommended: the first.** An answer counts if the form still has the very object that was checked, and the user has not typed, cancelled or asked again. A submit compares every line, and only the newest one counts. A lock saves nothing: the form can change a locked line too. An answer moves the focus only if the user has done nothing since.

One case is silent: if the form itself changes a line during its check (a total), the row stays open and nothing says why. Submit checks it again.

**The contract of the source**

1. `getRow` gives another object after a change and the same one otherwise; `getRowIds` the same array until the order changes.
2. `restoreRow` writes the line as given, then calculates what is _calculated_, in every line. What the form only _fills in_ for a choice is not filled in again.
3. `getErrors` is about the values of now: an answer about older ones writes no error.
4. A check may throw. If it never answers, the row stays open and says that it is being checked, until the user types or cancels. The session has no timeout.
5. `subscribeRow` can stay optional; it is for speed only.

**Point 2, who calculates after a cancel:** with the source, no sequence of 3,000 failed. When the session put the whole form back, 1,541 did (text in other rows was lost); when it undid the effects of its own writes, 735 (two rows with an effect on one line). The sample form of the spike calculates in `setField` only, so it is wrong.

**Point 3 is not met by react-hook-form 7.94 with asynchronous rules.** Its `trigger` writes the errors of an old answer, also over a newer one, and on the _wrong line_ when one above was removed. Such an app has to keep the errors by line id itself; the docs and the contract test for sources must cover it.

## 2. A real browser

Production build, 200 open rows of 10 fields, 1440 x 900, over a plain store. Times at 4x throttle on a shared computer, medians of three runs or more: **a first look, no verdict**.

| Measure                                            | Limit | Spike                     | Changed as below |
| -------------------------------------------------- | ----- | ------------------------- | ---------------- |
| React commits per scroll frame, both browsers      | 1     | **2** (148 of 170 frames) | 1                |
| Elements in the grid, at most                      | 2,500 | 2,098                     | 2,098 (a)        |
| Elements kept outside the page                     |       | **3,888**                 | none             |
| Event listeners after one way through              |       | **280,201**               | 581              |
| Memory open, after the way, unmounted (MB)         | 40    | 7.7, 22.4, 4.4            | 5.8, 7.0, 4.5    |
| Key (ms); 1.1 to 1.3 with one open row             | 2     | **2.8 to 3.4**            | 1.2 to 1.7       |
| Scroll frame, 1 row (ms); 4 to 7 with none open    |       | 14 to 31                  | 16 to 22         |
| Scroll frame, 10 rows (ms); 8 to 12 with none open |       | 25 to 36                  | 33 to 44         |
| Focus and caret after the row left and came back   |       | kept                      | kept             |
| An open native select                              |       | **closed** (Chromium)     | open             |
| A composition (Chromium only)                      |       | **broken**: "に日本"      | whole: "日本"    |

(a) And one empty holder per field on screen beside the grid, about 380 (calculated). Together that is close to the limit.

- **Commits, elements, memory.** The spike sees in the page that a row has come, renders again, and keeps every field for ever. Drawn from `windowRowIds` of `useGridSelector`, which is public, the fields come in the same commit as their row, and those outside the window are dropped, except in the focused row. The typed text is in the session.
- **Listeners.** Each field is a portal, and React listens to about 140 events on each. An empty holder that React keeps, with an element inside that moves into the cell, needs none.
- **Select and composition: a fault of `@bmesh/react` that cell editing has today.** The focused row outside the window is put last in the list, so its element moves and loses the focus for a moment. In its right place it does not. Measured in cell editing too: "に日本" before, "日本" after. The 885 tests of the package pass. It costs every grid 24 B gzip and leaves 9 B under the ceiling of the typical grid.
- **Scroll time is not solved.** Half of the extra is script for the fields of new rows, half is style, layout and paint of 300 native inputs. A fast scroll got slower, since fields are made again. To try: plain text in the rows without the focus, or fields only when the scroll rests.

## 3. What the design has to change

1. Fields come from the window of the grid, without portals. "Never unmounted" then holds for the text, the focused row and editors of a whole row. A field without the focus that scrolls away loses its undo history, a custom cell editor its own state.
2. `@bmesh/react` does change: the place of the focused row.
3. The contract above, an outcome `failed`, and a limit for a scroll with open rows. A paste says what a locked line refused, and Escape takes out the lines that it added. `connectRows` also updates a line that moves.

**For the owner:** point 1 goes further than question 1 of the design about INV-20, since the unfocused fields leave as well. No decision of section 8 changes.

## 4. The size

Measured as in the paper, on a copy of `feat/held-rows` with Bun 1.5.0, where the spike gives 13,207 B (13,203 in the paper). With both changes: **36,210 B minified, 13,511 B gzip**, and 5,592 B beside cells and new items.

**New estimate when done: 14,600 to 16,000 B gzip, most likely about 15,200**, CSV included. That is a judgement about the known list: hidden columns, messages, marks, changes of adapter and language, batches, texts.

## 5. What stays, and what was not tried

In `packages/editing/src/row`: the form with late checks, the random test with its model, and a small reference session, so that the test runs before the mode exists. It finds eight faults built in on purpose. The mode takes the place of the reference; the changed spike passed the same test over a real grid.

Not tried: a form library in the browser, more columns than fit on the screen, right to left, touch, WebKit, a composition in Firefox, a custom editor per cell, batches, a quiet run.
