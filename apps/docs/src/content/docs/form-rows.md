---
title: Edit the lines of a form
summary: Show the lines of a form in a grid and edit each as a whole. The form library has the values, the rules and the errors.
group: features
order: 20
---

A form can show its lines in a grid and edit each as a whole. The form library has the values, the rules and the
errors; the grid shows them. Nothing goes to a server: each key goes to the form, and the app sends the form.
The `row-mode` example has this with react-hook-form, a rule across the lines, amounts that the form
calculates, and a paste.

```tsx
import { useState } from "react";
import { useForm } from "react-hook-form";
import type { ColumnDef } from "@bmesh/core";
import { columnErrors, connectRows } from "@bmesh/editing";
import { RowEditing, useRowEditing } from "@bmesh/editing/react";
import { linesOf } from "@bmesh/editing/react-hook-form";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/editing/styles.css";

interface Line {
  key: string;
  text: string | null;
  amount: string | null;
}

const columns: readonly ColumnDef<Line>[] = [
  { id: "text", field: "text", type: "string", header: "Text", editable: true },
  { id: "amount", field: "amount", type: "number", header: "Amount", editable: true },
];
const editors = { text: { maxLength: 40 }, amount: { required: true } };
const errorsOf = columnErrors({ columns, editors });

export const Lines = ({ first, send }: { first: Line[]; send(lines: Line[]): void }) => {
  const form = useForm<{ lines: Line[] }>({
    defaultValues: { lines: first },
    resolver: (values) => {
      const wrong = values.lines.map((line) =>
        Object.fromEntries(
          Object.entries(errorsOf(line)).map(([field, message]) => [field, { type: "x", message }]),
        ),
      );
      const isValid = wrong.every((errors) => Object.keys(errors).length === 0);
      return isValid ? { values, errors: {} } : { values: {}, errors: { lines: wrong } };
    },
  });
  const [source] = useState(() =>
    linesOf(form, { name: "lines", key: "key", fields: ["text", "amount"] }),
  );
  const [rows] = useState(() => connectRows({ source, columns }));
  const api = useGridApi({ adapter: rows.adapter, getRowId: rows.getRowId });
  const session = useRowEditing({
    api,
    rows,
    editors,
    newRow: () => ({ key: crypto.randomUUID(), text: null, amount: null }),
  });
  const submit = async () => {
    if (await session.validateAll()) send(form.getValues("lines"));
  };
  return (
    <>
      <BMesh api={api} aria-label="Lines" overlay={<RowEditing session={session} />} />
      <button onClick={() => session.addRow()}>Add a line</button>
      <button onClick={submit}>Send</button>
    </>
  );
};
```

`linesOf` comes from an entry of its own, and only this entry needs react-hook-form (7.90 or later). It takes the
form and `LinesOptions`, and gives a `DraftSource` with all that row mode can use (`FormLines`):

- `name`: where the list is, as "lines" or "invoice.lines". A form with several lists has a source for each.
- `key`: the field that tells the lines apart. Each line has a text of its own in it, which stays the same when a server
  sends the line again. Two lines with the same key are reported with `console.error`.
- `fields`: what the rules of the form are about. `commitRow` checks these fields; `validateAll` checks the whole form.
- `limits`: the fewest and the most lines.
- `calculate(lines)`: what follows from all lines, as a running total. It runs after every change.
- `fillIn(field, value)`: what the form fills in when the user changes a field.

Make it once, in `useState`. There is nothing to end: it listens to the form only while a grid shows the lines, and reads
what changed when one comes back. Until then nothing is calculated. The types `LinesForm`, `FormLine` and `LineKey` are
for a function of your own around it. The lists,
plain objects and dates in a line are copied. Anything else, as a file, a `Map`, a function or an object of a class, stays
the same one; to change it, write another one into the form. A copy of a line
(`duplicateRow`) gets a new UUID as its key and keeps the rest; to change more, replace `duplicate` of the source, as the
`row-mode` example does.

An error of a whole line is shown as the message of its row, and goes when the line changes. A server's errors, which the
app sets with `form.setError`, go from the form too when their value changes, so it can be sent again without a resolver.
With `shouldUnregister: true` the list is empty after the mount, as with `useFieldArray`.

**Another form library.** Write a `DraftSource` for it: an object with `getRowIds`, `getRow`, `setField`, `validateRow`,
`getErrors`, `subscribe` and `restoreRow`; the rest is optional. Its [rules](#the-rules-for-a-source) are below, and
`checkDraftSource` tests them. Without a form library, give `createDraftStore()` to `connectRows` (`ConnectRowsOptions`,
`RowSource`).

A grid edits [cells](../editing/) or rows, not both. The adapter of the lines comes from `connectRows`, so `useRowEditing` needs the `api` and
no option of the grid. It offers no sort, filter or group for the lines: their order is that of the
form. Amounts are kept as exact text and dates as `yyyy-mm-dd`; a `Date` object in the form is not a valid date
here.

## What the user can do

| Action                  | What happens                                                                 |
| ----------------------- | ---------------------------------------------------------------------------- |
| Enter, F2, double click | Opens the row, with the focus in that field. Several rows can be open.       |
| Enter                   | Checks the row and closes it. With an error it stays open, on the first one. |
| Escape                  | Puts the row back as it was. A row that was only just added goes.            |
| Tab, Shift+Tab          | The next or previous field, then that of the next open row, then out.        |
| Paste of a sheet        | Fills the cells to the right and below, and adds rows for the rest.          |

What a paste left out (rows over the maximum, cells that do not fit or cannot be changed) is said below the field, and
to a screen reader. A cell with a wrong value keeps it, and is marked when the row is checked.

A press outside leaves a row open. An open row that is scrolled away keeps what was typed; its fields are made
again when it comes back, except in the row with the focus.

## The session

`useRowEditing` (`UseRowEditingOptions`) makes a `RowSession`; `createRowSession` (`CreateRowSessionOptions`) is the
same without React. `editors` takes the `CellEditorSpec` of the cells, and `renderEditor` of a column works here too.
What `interaction.isRowLocked` of the grid, `isRowLocked` here or `editable` of the column refuses cannot be changed.

- `openRow(id, { columnId, focus })`: for rows that are open from the start, call it for each, with the focus for
  the first only.
- `commitRow(id)` returns a `CommitOutcome`: `committed`, `invalid`, `busy` (the same values are being checked),
  `superseded` (the row changed meanwhile), `failed` (the check threw) or `closed`. `cancelRow(id)` is Escape.
- `validateAll()` checks the form, opens the rows with errors and focuses the first. It is true only for a form that
  is still the one that was checked. `reopenInvalid()` does the opening alone, for errors that came another way: in
  `onInvalid` of `handleSubmit`, or after `form.setError` with what a server refused.
- `addRow(seed, index)`, `duplicateRow(id)` and `removeRow(id)` stay within `limits` of the source, and say so when
  they refuse. `canAdd()` and `canRemove()` are for the app's buttons.
- `paste({ rowId, columnId }, text)` is the paste; without a target it adds rows at the end. For a file:
  `session.paste({}, csvToPaste(csv), { copied: true })`. Leave `copied` out when the amounts of the file have a
  decimal comma: then they are read in the locale of the grid.

`getView()` is a `RowView`, `getRow(id)` a `RowState` and `getCell(id, columnId)` a `DraftCell`; `onEvent` tells of a
`RowSessionEvent`. A `RowTarget` is a row and a column.

## A reset, and what Escape goes back to

After `form.reset(fresh)` an open row stays open and shows the new values; what was typed in it is gone. Escape goes
back to the new values, and never to those from before the reset. The same goes for a whole line that the app writes. A
row that is not in the new lines closes. A single field that the app writes while the row is open, as one that it
looked up, goes back with the rest of the row.

## The checks

Each column checks its own value: a number, a date, `required`, `maxLength`. **Give these checks to the rules of the
form too**, with `columnErrors` (`ColumnErrorsOptions`) as above. Text that is no value, such as "12x", goes to the
form as it was typed, and a form that is sent by its own submit button would send it. That holds for a field too that
another one has locked meanwhile: the row says which one it is. "1.50" is no number for a German user, but it is one in
the notation of the form; it goes there as "?1.50", so that no rule takes it for 1.5.

A check may answer late. The user can type on; that ends the check, and Enter asks again. An old answer closes
nothing and moves no focus. A check that never answers leaves the row open.

An error of a field without a column, and one of `getRootError()`, are said for the row and for the form. To a
screen reader each field says its error, and the form's is an alert. When the form refuses and no error is in the lines,
the alert says that nothing was sent.

## The rules for a source

Row mode depends on them, and `checkDraftSource` (`DraftSourceTrial`) tests them in any test runner:

```ts
import { checkDraftSource } from "@bmesh/editing/testing";

const problems = await checkDraftSource({
  create: () => sourceOf(makeForm()), // three lines or more, all valid
  field: "amount",
  valid: "7",
  invalid: "12x",
  newRow: makeLine,
});
expect(problems).toEqual([]);
```

1. `getRow` gives another object after a change of the row, and the same one otherwise; `getRowIds` the same array
   until rows come, go or move.
2. `restoreRow` writes the row as given, then calculates what is calculated, in every row. What the form only fills
   in for a choice is not filled in again.
3. `getErrors` is about the values of now. **`trigger` of react-hook-form does not do this by itself when rules answer
   late:** it writes the errors of an old answer, and on the wrong line when one above was removed. `linesOf`
   therefore keeps the errors by the key of the line.
4. A check may throw: the row stays open and says so.
5. A form whose rows can be replaced from outside has `getBase`: what it got last for the row, which is what Escape goes
   back to. Without it Escape would write the old values over the new ones. `checkDraftSource` cannot test this.

`batch(run)` is optional: with it a paste is one change of the form, and not one for each cell.

## An editor for the whole row

```tsx
<RowEditing session={session} renderRowEditor={(context) => <LineEditor context={context} />} />
```

`RowEditingProps` takes it. The editor gets a `RowEditorContext`: the `row`, `setValue(columnId, value)`, `error(columnId)`,
`groupProps`, `fieldProps(columnId)` with the id and the aria attributes, `errorId(columnId)` for the element that says
the error, `commit` and `cancel`. Give `ref` to the element that takes the focus; it may come after the data is loaded.
The editor has the height of the row, and stays while the row is open.

In a `renderEditor` of a single column, `commit` and `cancel` do nothing: Enter and Escape in it do that for the row.
