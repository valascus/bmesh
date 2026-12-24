# Row mode: the lines of a form in a grid

Design note for section 5.3 of [`remaining-work.md`](./remaining-work.md), 2026-12-23. Not built; a throwaway spike measured size and renders. The price is in [`row-mode-council.md`](./row-mode-council.md).

## What the app writes

The form library has the values, the rules and the errors. The app says so once, in a `DraftSource`:

```tsx
const form = useForm({ defaultValues: { lines }, resolver });
const [source] = useState(() => linesOf(form)); // a DraftSource, below
const [rows] = useState(() => connectRows({ source, columns }));
const api = useGridApi({ adapter: rows.adapter, getRowId: rows.getRowId });
const session = useRowEditing({
  api,
  rows,
  newRow: () => ({ key: crypto.randomUUID(), name: null, amount: null }),
});

// in the <form>; submit: if (await session.validateAll()) send(form.getValues())
<BMesh api={api} overlay={<RowEditing session={session} />} />
<button type="button" onClick={() => session.addRow()}>Add a line</button>
```

`linesOf` is about 45 lines. It goes into the docs and `apps/examples`, not into a package: each app copies it, and no package depends on a form library. Its core:

```ts
getRow: (id) => rows[at(id)], // a copy; replaced when the line changes
setField: (id, field, value) => form.setValue(`lines.${at(id)}.${field}`, value),
validateRow: (id) => form.trigger(fields.map((field) => `lines.${at(id)}.${field}`)),
restoreRow: (id, line) => { form.setValue(`lines.${at(id)}`, line); form.clearErrors(`lines.${at(id)}`); },
```

`form.subscribe` tells it what changed. Found in the spike (react-hook-form 7.94): `trigger("lines.1")` answers false and stores no error, so the fields have to be named. Each line needs a key of its own.

The session also has `openRow`, `commitRow`, `cancelRow`, `reopenInvalid`, `duplicateRow`, `removeRow`, `canAdd`, `canRemove`, `paste` and `focusField`. The buttons of a row are the app's, in an `actions` column.

## Which module does what

| Module (in `packages/editing/src`) | Job                                                                                                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `row/row-source.ts`, new           | `connectRows`: an adapter that shows the source as rows. A change is a live patch, so nothing is read again. No sort, filter or group is offered (INV-23) |
| `row/row-session.ts`, new          | Open rows with their snapshots and typed text; commit, cancel, limits, paste; the edit controller of the grid                                             |
| `react/row-surface.ts`, new        | One element per field, moved into its cell whenever the cell is there                                                                                     |
| `react/row-editing.tsx`, new       | Draws the fields into those elements; Escape, Enter, Tab and paste; the editor of a whole row                                                             |

**Reused:** `parsePasteGrid`, the normalisers and validators, `cellEditorOf`, `LocalText`, the styles of the editor host, the core seams (`attachEditController`, `setCellEditState`), and `DraftField`, whose type gets wider and whose bytes do not change. **Not used:** the session and the strip of the new items, and `createDraftStore`. That is one more `DraftSource`, and by its type fits a grid without a form library (not tried).

Core and `@bmesh/react` do not change. The texts go into a group of their own, as on the branch of 5.1; in the common catalogue they would make every grid bigger.

## How a row lives

**Open.** Enter, F2 or a double click on a cell, or `openRow`. Typing on a closed cell does not open it. The session keeps `getRow(id)` as the snapshot and focuses the first field that can be edited, or the cell that was used. Several rows can be open.

**Type and commit.** Each key goes to `source.setField`; the field shows the text as typed until something else writes the value. On commit the columns check their own rules (number, date, required, length), then `validateRow` runs. A row with an error stays open, with the focus on the first one. If the row was closed while the source was still checking, the answer is dropped. Then the row closes and its cells show the new values.

**Cancel.** `restoreRow(id, snapshot)`. A row that was just added and never committed is removed instead, unless `limits.min` forbids it.

**Who owns what.** The source: values, errors, rules, order. The session: open rows, snapshots, typed text. The grid: focus and scroll.

**Keys.** The grid leaves every key in a field alone. Row mode takes Escape (cancel; a dialog around the grid stays open), Enter (commit; not while composing, on a button, or Shift+Enter in a text of several lines) and Tab (next field, then the next open row; past the last one it leaves the grid, which stays one tab stop).

**One key, one field.** Each field listens to its own row and compares its own value. An open row is not patched for what its fields show, only for what they do not, such as a computed total. Counted with 200 open rows, 30 or all 200 of them drawn, without a real browser: one field renders per key, and the grid publishes nothing.

**Never unmounted (INV-20).** The renderer keeps only the focused row outside the window, not all open ones. So the editor is not a child of the cell (ADR-0025). Its element is made when the cell is first on screen, waits outside the page while the row is scrolled away, and comes back with its text and state. In the spike it was the same element afterwards, and the way back rendered nothing.

## The tests

| Test    | Design                                                                                                                   | In the spike                              |
| ------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| T-ED-20 | `commitRow`, `cancelRow`, Enter, Escape                                                                                  | works, with composing and Tab             |
| T-ED-21 | `addRow`, `duplicateRow`, `removeRow`; a refusal at `limits` is announced                                                | works                                     |
| T-ED-22 | the app calls `openRow` per row, the first with focus                                                                    | 200 rows open                             |
| T-ED-23 | `validateAll` opens every row with an error and focuses the first; `reopenInvalid()` for a form that validates by itself | works for `validateAll`                   |
| T-ED-24 | `paste`; lines past the end are added up to `max`, and what is cut is said. CSV: a reader of its own, about 0.3 KB       | paste works; the reader was only measured |
| T-ED-25 | `getErrors` after any change; `getRootError` as an alert                                                                 | works                                     |
| T-ED-26 | the source writes the other fields; the grid shows them, also in closed rows                                             | works                                     |
| T-ED-27 | `renderRowEditor` gets `ref`, ids and aria attributes; the focus comes when `ref` does                                   | works, loads once                         |

T-ED-28, the row case: values go through as text. 10 decimals were tried, dates were not.

## Where `DraftSource` does not suffice

The smallest change is **one optional member**, `batch?(run: () => void): void`. A paste of 500 rows by 10 columns is 5,000 calls of `setField` without it, and a form may validate after each. The rest is wording in the contract:

- `getRow` gives another object after a change and the same one otherwise.
- `subscribe` also fires for errors. Without `subscribeRow`, every field on screen compares its value on each key.
- The `columnId` of `setField` and the keys of `getErrors` are fields of the row; an error of no column is shown for the row. `insert` needs a whole row, so the session asks for `newRow`.

The type is written twice, in core and in editing; one should go. `attachDraftSource` in core has no caller but a test: a candidate for 5.2.

## Choices that the plan leaves

| Choice                        | Proposal                                              | Price                                                            |
| ----------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------- |
| A press outside an open row   | It stays open; the form has the values already        | A user can leave rows open; submit checks them                   |
| Text that is no value ("12x") | Goes to the form as typed, so its rules refuse it too | A form without a rule for the field holds it until `validateAll` |
| Enter                         | Commits, closes, focus on the cell                    | One key more to go on in the next row                            |
| Cells and rows in one grid    | Not both: a grid has one edit controller              | A form that wants both needs two grids                           |
| Height of a whole-row editor  | That of the row; more goes into a popup               | Tall editors need a popup                                        |

## Changes that the council asked for

They hold over the text above.

- **Revisions.** The answer of a check counts only for the state of the row that it checked, and `validateAll` only for the state of the form. A check that throws has a defined result: the row stays open and says so.
- **The checks of the columns** can be called from the rules of the form. Otherwise a form that is sent by its own submit button skips them, and text such as "12x" goes out.
- **Cancel with dependent fields.** `restoreRow` puts one line back. The contract says who calculates the other lines again; T-ED-26 tests it.
- **Paste.** Lines that a paste adds are new lines, so Escape removes them. Which cells can be edited is asked per row, and what was refused is said (INV-4).
- **Batches.** The session needs one of its own for its messages, besides `batch` of the source.
- **Contract of `DraftSource`.** `getRowIds` returns the same array until the order changes. `subscribeRow` is needed for the speed of typing; whether it becomes required is decided with the first trial. A contract test for sources is shipped, because each app writes its own.

## Still to build, beyond the spike

What the paper lists, and copying from an open row, which would give the values from before; tests in a real browser and with random steps; right to left; touch. A `date` column whose values are text throws in `defaultFormatValue`; a `string` column with a date editor works.

## The bundle scenario

For `perf/consumer-bundle.ts` of `feat/held-rows`, after `editingGrid`; report only. Without the module the bundle fails, so it is not committed.

```ts
/** The lines of a form in a grid. The source, and so the form library, is the app's. */
const ROW_IMPORTS = `import { connectRows } from "@bmesh/editing";
import { RowEditing, useRowEditing } from "@bmesh/editing/react";`;
const ROWS = `const rows = connectRows({ source: globalThis.__form, columns });
const Lines = () => {
  const api = useGridApi({ adapter: rows.adapter, getRowId: rows.getRowId });
  const session = useRowEditing({ api, rows, newRow: () => ({ id: "", name: "" }) });
  return createElement(BMesh, { api, overlay: createElement(RowEditing, { session }) });
};`;
// in EDITING_SCENARIOS: "u-editing-rows", "u-editing-all"
// in ENTRIES, after "u-editing-both":
  "u-editing-rows": typicalGrid(`${ROWS}\nconst App = Lines;`, ROW_IMPORTS),
  "u-editing-all": `${ROW_IMPORTS}
${editingGrid({ cells: true, items: true })}
${ROWS}
createRoot(document.getElementById("lines")).render(createElement(Lines));
`,
```

## As built

2026-12-24. As above, with the changes of the council and of the trials. What an app and a user see is in the docs, in `editing.md`.

| Measure                                                      | Limit    | Now                          |
| ------------------------------------------------------------ | -------- | ---------------------------- |
| Rows over the plain grid (`u-editing-rows`), gzip            | 16,400 B | 15,875 B (42,405 B minified) |
| Beside cells and new items (`u-editing-all` less both), gzip | 8,400 B  | 6,606 B                      |
| Plain grid, minified and gzip                                |          | the same to the byte         |
| React commits per scroll frame, 200 open rows, both browsers | 1        | 1                            |
| Elements in the grid then, at most                           | 2,500    | 2,098                        |
| Key, 200 open rows, 4x throttle, median                      | 2 ms     | 1.6 ms                       |
| **Scroll frame, 200 open rows, one row a frame, 4x, median** |          | **18.4 ms**; 4.8 with none   |

The times were taken on a shared computer: no verdict. The scroll was left as it is.

- `linesOf` is not copied by each app, as planned above, but is the entry `@bmesh/editing/react-hook-form`, with the form library as an optional peer (the owner, 2026-12-24). It listens to the form only while something listens to it.
- It has about 500 lines with its types, and not 45. It keeps the errors by the key of the line, takes over those of the form's own submit and of `setError`, knows a reset, compares by content, and writes a paste as one change.
- An open row is written into the grid at each key, so a copy and `api.getRow` have what is on screen. A key is still one commit; it costs about 0.35 ms more than holding the row back until it closes (medians of four runs each).
- `checkDraftSource` of `@bmesh/editing/testing` is the contract test.
- The texts of the paste are those of the new items, so row mode carries all of that group. A group of their own for the paste would make it smaller, and the new items a little bigger.

## Known and rare

None of these loses data.

- A submit that typing overtakes returns false without a message; the user is typing at that moment.
- When the form changes a row during the check of that row, the row stays open and does not say why.
- A closed row with an error has no mark, when `reopenInvalid` is off.
- Moving, pinning or unpinning a column while a field of it has the focus can drop the focus. The text stays.
- Resizing a column draws all open fields again.
- With very many columns, the fields of those off screen exist too, outside of the grid.
- A `Date` object in the form is no valid date: dates are text.
- A row that is locked as a whole while it holds a wrong text can only be put right by what locked it, or with `cancelRow`.
- Two pasted cells that each fill in the other: the last one written wins.
- An error that the app sets during a check of the same line goes when that line changes before the answer.
- `linesOf` copies the lists, plain objects and dates in a line. A file, a `Map`, a function or an object of a class stays the same one, so a change inside of it is not seen.
- With `form.reset(values, { keepDefaultValues: true })` only lines that it changes count as replaced.
- `form.setValue("lines.2", …)` on a list of one line throws in `linesOf`.
- Without a resolver, an error that the app sets on the list itself (`setError("lines", …)`) refuses every later submit until the app calls `clearErrors`.
- Two lines that get the same key while the grid is shown make `connectRows` throw. `linesOf` names the key in the console before that.
- When a submit is refused while no grid listens and lines move after it, `linesOf` shows the error at the wrong line.
- An error can disappear until the next check, when the grid removes a line and the app then puts one before the others.
- A check that never answers keeps the listener of `linesOf` on the form.
- The form of `useForm()` without a type does not fit `linesOf`.
