---
title: Managing columns
summary: The column chooser, the column menu, the + that inserts a hidden column, a header over groups of columns, and a toolbar model for your own design system.
group: features
order: 17
---

Users show, hide, move, pin and resize columns in three places: the menu of a header, the "+" at its
edge, and a column chooser. `@bmesh/base-ui` has all three. They are imports of their own, so a grid
without them does not pay for them.

```tsx
import { BMeshColumnChooser, BMeshColumnHeaderControls } from "@bmesh/base-ui";
import { BMesh, useGridApi } from "@bmesh/react";

const Accounts = () => {
  const api = useGridApi({ adapter, getRowId });
  return (
    <>
      <BMeshColumnChooser api={api} />
      <BMesh
        api={api}
        aria-label="Accounts"
        renderColumnHeaderControls={(context) => (
          <BMeshColumnHeaderControls context={context} insert />
        )}
      />
    </>
  );
};
```

The example `?example=columns` of the examples app shows them together.

## One list of columns

An adapter needs the columns to ask for rows, and the grid needs them to show the rows. Write them once, with
`defineColumns`, and give the list to both:

```tsx
import { BMesh, defineColumns, useLocalRows } from "@bmesh/react";

interface Payment {
  id: string;
  payee: string;
  due: string;
  amount: string;
}

const columns = defineColumns<Payment>([
  { field: "payee", type: "string", header: "Payee", width: 240 },
  { field: "due", type: "date" },
  {
    field: "amount",
    type: "currency",
    currency: "EUR",
    // `value` is a string here: what the field `amount` holds.
    renderCell: ({ value }) => <strong>{value}</strong>,
  },
]);
const paymentId = (row: Payment) => row.id;

const Payments = ({ rows }: { rows: readonly Payment[] }) => {
  const adapter = useLocalRows({ rows, columns, getRowId: paymentId });
  return <BMesh adapter={adapter} columns={columns} getRowId={paymentId} aria-label="Payments" />;
};
```

`defineColumns` fills the `id` with the `field` when a column has none. Two columns of one field need an `id` of their own.
What it takes is a `ColumnInput`; what it gives back is a plain list of `DataColumn`: a `ColumnDef` and a
`ReactColumnOverlay` in one. Add columns that only the grid has where you pass them:
`columns={[selectionColumn(), ...columns]}`.

Two lists still work: definitions for the adapter, and for the grid overlays that name a column by its `id`.

**The adapter decides what a column is.** An overlay may repeat what the definition says. When it says something else:

| In the overlay                                                                 | What happens                                                             |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| another `field`, `type` or `filterOperators`                                   | the grid refuses the columns, and names the column and the fact          |
| another `values`, `currency`, `timeZone`, `serverKey`, `groupable`, `editable` | the definition counts; development warns once, by column and fact        |
| a `valueGetter` for a column that the adapter reads itself                     | it is not called, nor is one beside a `field`; development warns as well |
| functions such as `filterValue` or `sortValue`                                 | those of the adapter count; they are not compared                        |
| `actions` of a column of type `actions`                                        | those of the overlay count, unless the list is empty                     |

To show another value, use `formatValue` or `renderCell`.

## What a column says

| Column definition                    | Effect                                                                                                                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hidden: true`                       | Starts hidden. The initial state, a view and the user come first; "Reset columns" and `resetViewState` hide it again. The overlay (`ColumnOverlay.hidden`) goes before the definition, also with `false`. |
| `lockVisible: true`                  | Cannot be hidden: `setColumnVisibility` returns a `validation` error, and menu and chooser say "(always shown)". One that starts hidden can be shown.                                                     |
| `usesClock: true`                    | What it shows depends on today. Its cells are written again when the day changes in `clock.timeZone` (the browser's without one).                                                                         |
| `system: true`, or `type: "actions"` | Not in the chooser, no menu and no "+".                                                                                                                                                                   |
| `pinned: "start"` in the definition  | Can be pinned to the other side, but not unpinned: the menu says "(always pinned)". Leave `pinned` out and set it in the initial state if users may.                                                      |

`hidden` is a default, like `width` and `pinned`: `getState().columns.hidden` lists the column. A saved view or
state that does not name it, because the column is newer, leaves it hidden, and so does an adapter that brings
it later (`setAdapter`). Changing `hidden` of a column that the grid has already changes only what Reset does.

For `usesClock` the grid looks at the date each quarter of an hour, while such a column shows. It asks for
nothing and does not render: it repaints the rows on screen, and draws what a `renderCell` of the column returned
anew. A row that sorts by today stays where it is until the next refresh.

## Your own header label

`renderHeaderLabel` of a column shows something else than the `header` text: an icon, a unit, a help button. It
gets `HeaderLabelProps` (`api`, `column`, `label`). Sorting, resizing, moving, the column menu, the accessible
name (the `header` text) and `aria-sort` stay as they are, and so do the chips, the chooser and the exports,
which say the `header` text. Put a control of your own in an element with `data-bmesh-header-control`, so that a
click on it neither sorts the column nor drags it.

```tsx
import { defineColumns } from "@bmesh/react";

const columns = defineColumns<{ amount: number }>([
  {
    field: "amount",
    type: "number",
    header: "Amount",
    renderHeaderLabel: ({ label }) => <span title="Net of tax">{label} (net)</span>,
  },
]);
```

`false` and `null` leave the `header` text. With more than one sort, the name says the place of the column
among them. The header is drawn again with the columns: a label that reads state of your component needs a new
`renderHeaderLabel`, which an inline one is.

## Column groups

A second header row names groups of columns: "Bank" over date, reference and amount, "Ledger" over the next two.
`columnGroups()` of `@bmesh/react` makes the option; a grid without it does not bundle the code.

```tsx
import { BMesh, columnGroups, defineColumns, useLocalRows } from "@bmesh/react";
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";

type Payment = { id: string; paid: string; ref: string; amount: string; due: string; net: string };
const rows: Payment[] = [
  {
    id: "p1",
    paid: "2027-01-08",
    ref: "NW-7",
    amount: "1250.00",
    due: "2027-01-05",
    net: "1250.00",
  },
  { id: "p2", paid: "2027-01-15", ref: "FB-2", amount: "80.10", due: "2027-01-15", net: "80.00" },
];
const columns = defineColumns<Payment>([
  { field: "id", type: "string", header: "Item", width: 100 },
  { field: "paid", type: "date", header: "Date", width: 130 },
  { field: "ref", type: "string", header: "Reference", width: 130 },
  { field: "amount", type: "currency", currency: "EUR", header: "Amount", width: 130 },
  { field: "due", type: "date", header: "Due", width: 130 },
  { field: "net", type: "currency", currency: "EUR", header: "Booked", width: 130 },
]);
const groups = columnGroups([
  { id: "bank", header: "Bank", columns: ["paid", "ref", "amount"] },
  { id: "ledger", header: "Ledger", columns: ["due", "net"] },
]);
const getRowId = (payment: Payment) => payment.id;

export const Payments = () => {
  const adapter = useLocalRows({ rows, columns, getRowId });
  return (
    <div data-bmesh-theme="light">
      <BMesh
        adapter={adapter}
        columns={columns}
        columnGroups={groups}
        getRowId={getRowId}
        aria-label="Payments"
        style={{ height: 400 }}
      />
    </div>
  );
};
```

A `ColumnGroup` has an `id`, the ids of its `columns` and a `header` (default: the id). There are two levels: a
group holds columns.

- **Groups follow the columns, and hold none of them fast.** The user moves, hides, pins and resizes each column as
  before. Where the columns of a group stand apart, or some are pinned, its header is there over each part. A group
  without a visible column has no header, and without any header there is no second row.
- A column without a group has an empty place above; its own header stays where it is.
- The option follows its prop, as `messages` does. A value with the same content changes nothing, and no change
  asks the adapter for rows. `createGrid` takes it too, once.
- **Groups that come later** than the grid: start with `columnGroups([])`, not with `undefined`. A grid without the
  option has another header element, so the headers are made anew when the option comes or goes: an open column menu
  closes, the focus in the header is lost and a resize ends. From an empty list to a full one all of it stays.
- A column id that no column has, and a column in two groups (the first counts), are warned of once in development.
- A long name ends with an ellipsis, and goes along while its group is scrolled sideways.
- `renderLabel` of a `ReactColumnGroup` draws something else than the name, which stays the accessible name. It
  gets `GroupLabelProps`: `api`, `group`, `label` and the `columnIds` under this header. Return `null` for the name.
  Keep the groups outside of the component: an inline `renderLabel` is taken over and drawn again with each render.
- The header of a group has no acts: a click and Enter do nothing, and the menus stay with the columns.
- Arrow up goes from a column to its group, left and right from group to group, arrow down to its first column in
  view. A screen reader hears a header row more, with the columns that each group spans.
- No saved view, URL or `getState()` holds the groups, and a copy or a CSV file has no line for them. Print shows
  them. For Excel give `buildExcelWorkbook` the [names](../export-print/#excel).

With a theme a quiet line stands under and after each group. `--bmesh-header-group-height` sets the height of the row
(default: that of the header). In a rule of your own, `.bmesh-header-group[data-bmesh-column-group="bank"]` is the
header of one group. The value of the option is a `ColumnGroupsModel`. The example `?example=column-groups` has 40
columns.

## Columns written inline

Columns that are made during render are taken over again at each render, so that a `renderCell` that reads state
of your component is up to date. A component that also renders with each change of the grid then renders for
what it just caused. The grid stops that within one task, after the columns were taken over three times. A
component that hears of the grid later, from a timer or a throttle, goes on: development says once that the
columns are new on each render. Keep such columns outside of the component or in `useState` or `useMemo`.

## Column types

A column definition of the adapter has an `id` and a `type`. `ColumnDef` is one of these:

| Type of `ColumnDef` | `type`       | It also has                    |
| ------------------- | ------------ | ------------------------------ |
| `NumberColumnDef`   | `"number"`   | `field`                        |
| `StringColumnDef`   | `"string"`   | `field`                        |
| `DateColumnDef`     | `"date"`     | `field`, `timeZone`            |
| `CurrencyColumnDef` | `"currency"` | `field`, optional `currency`   |
| `BooleanColumnDef`  | `"boolean"`  | `field`                        |
| `EnumColumnDef`     | `"enum"`     | `field`, `values`              |
| `ActionsColumnDef`  | `"actions"`  | `actions`                      |
| `CustomColumnDef`   | `"custom"`   | optional `field` and `subtype` |

`field` is a `Field<TRow>`: a key of your row. A column without one can have a `valueGetter` (`ValueGetter`).
`FieldBackedColumnDef` is any definition with a `field`. In code of your own, `isFieldBackedColumn(column)`
tells them apart and `getColumnValue(column, row)` reads the value, from the field or the getter.

```ts
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "@bmesh/core";

const column: ColumnDef<Row> = {
  id: "size",
  type: "custom",
  valueGetter: (row) => (row.amount > 1000 ? "large" : "small"),
};

const read = (row: Row) =>
  isFieldBackedColumn(column) ? column.field : getColumnValue(column, row);
```

### Which columns can be sorted

| The adapter                                                       | Sorts by                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `InMemoryAdapter`, and any that says `local`                      | a column with a `field`, or with a `sortValue`                                       |
| any other                                                         | a column with a `field`, or with a `serverKey`: the name that the server is asked by |
| one with `capabilities.sorting.enabled: false`, whatever the rest | nothing                                                                              |

Header, keyboard, column menu (`ColumnHeaderSlotContext.canSort`), toolbar and saved views follow this one rule.
The header of another column has no `aria-sort` and a click does nothing; a view that sorts by it reports the
sort in `dropped`. A `sortValue` runs in the browser, so on a server it needs a `serverKey` beside it. In a
query, `SortClause.field` is the `field`; else it is the id of the column in memory and its `serverKey` on a
server. Do not give a column without a `field` the id that is the field of another one: the query means that one.

The last visible column cannot be hidden either. System columns do not count.

## The column menu

`BMeshColumnMenu` opens with a click or with Alt+ArrowDown on the header cell.

- **Move left, Move right** are the directions of the screen, also with `dir="rtl"`. They pass the next
  visible column, and are disabled at the ends and at the border of a pinned zone.
- **Narrower, Wider** change the width by 20 px and leave the menu open. Change the limits with
  `width={{ min: 60, max: 600, step: 10 }}`. An amount column never gets narrower than its widest loaded
  amount.
- **Pin, Unpin, Hide**, sort and group, and **Add a column after**, the "+" for the keyboard.

"Moved to position 2 of 7 visible columns": the menu counts what is on the screen. The chooser lists
hidden columns too, and counts all of its list.

After an act the focus is on the header cell of the column, wherever it is now; after Hide it is on the
neighbour. The grid's live region says what happened.

`BMeshColumnInsert` is the "+" alone.

## Sort, group and pin from your own buttons

`@bmesh/react` has one function for each act of a header. All return an `AdapterResult`: a refusal has
`ok: false` and says why.

| Function                                                 | What it does                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `cycleColumnSort(api, field, { multi })`                 | The next step of the sort of a field. With `multi` the other sorts stay.        |
| `setColumnSortDirection(api, field, direction)`          | Sorts `"asc"` or `"desc"`; other sorts stay.                                    |
| `clearColumnSort(api, field)`, `clearAllSorts(api)`      | Removes one sort, or all.                                                       |
| `groupColumn(api, field)`, `ungroupColumn(api, field)`   | Adds a group level at the end, or removes it.                                   |
| `pinColumnStart(api, id)`, `pinColumnEnd`, `unpinColumn` | Pins a column to a side, or releases it.                                        |
| `hideColumn(api, id)`                                    | Hides it. If the focused cell was in it, the focus goes to a visible neighbour. |

The sort and group functions take a field; the others take the id of the column. The options of
`cycleColumnSort` are `CycleColumnSortOptions`.

Without React, or with a sort that you keep yourself, `cycleSort({ sort, field, multi })` of `@bmesh/core`
(`SortCycleOptions`) gives the list of sorts after the same step: ascending, descending, none. `undefined`
means that no sort is left.

## Column filters

A column filter is a `ColumnFilterModel`: an operator with a `value`, a pair of values for `between`,
`values` for `in` and `notIn`, or nothing for `isNull` and `isNotNull`.

```ts
import { normalizeColumnFilterModel } from "@bmesh/core";

api.setColumnFilter("status", { op: "in", values: ["open", "held"] });
api.setColumnFilter("amount", { op: "gte", value: 100 });

normalizeColumnFilterModel({ op: "contains", value: "" }); // null: no filter
```

| Type or function             | What it is                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `ColumnFiltersState`         | The column filters of a grid, by column id.                                                 |
| `ScalarColumnFilterOperator` | `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `startsWith`, `endsWith`.                |
| `ListColumnFilterOperator`   | `in`, `notIn`.                                                                              |
| `NullColumnFilterOperator`   | `isNull`, `isNotNull`.                                                                      |
| `ColumnFilterValue`          | A `ColumnFilterScalarValue` (string, number, boolean) or a `ColumnFilterDateValue`, a text. |
| `isColumnFilterOperator(op)` | Whether an `Operator` can stand in a column filter.                                         |
| `normalizeColumnFilterModel` | The model, or `null` when it says nothing, such as an empty text or an empty list.          |

For a filter control of your own, the slot `renderColumnFilterControl` gets a `ColumnFilterSlotContext`:
`column`, `label`, `model`, `operators` (those the adapter and the column allow) and `setModel(model)`, which
waits a moment before it asks, as is right for typing. `useColumnFilter(api, column)` gives the same outside of
a slot. `column` is a `NormalizedColumn` of `api.getSnapshot().columnLayout`. The hook renders when the model,
the operators or the words change; a component that reads `snapshot` of the result renders with each change of
the grid.

A control that does not use these can ask for the same list:
`getColumnFilterOperators({ column, capabilities })` of `@bmesh/core` (`GetColumnFilterOperatorsInput`). The
list is empty when the column cannot be filtered.

`formatChipLabel({ column, model, formatContext, messages })` (`FormatChipLabelInput`) writes a filter as one
line, such as "Amount Greater than 100", for a chip of your own.

`BMeshColumnFilterControl` of `@bmesh/base-ui` is the ready control (`BMeshColumnFilterControlProps`:
`context`, `defaultOpen`). `BMeshColumnHeaderControls` puts menu, filter and "+" together
(`BMeshColumnHeaderControlsProps`: `context`, `filterContext`, `insert`). The props of `BMeshColumnMenu` are
`BMeshColumnMenuProps`: `context`, `defaultOpen` and `width`.

## Requests

None of this asks the adapter for anything, with one exception: showing a
[computed column](/bmesh/query-surface/) that no sort, filter or group used asks once. With
[linked tables](/bmesh/multi-grid/) each act is one change in the other tables.

## Your own chooser

`useColumnChooser(api, options)` is the chooser without its looks. It renders again only when the
columns change.

```tsx
import type { GridApi } from "@bmesh/core";
import { useColumnChooser } from "@bmesh/react";

const Chooser = ({ api }: { api: GridApi<Row> }) => {
  const chooser = useColumnChooser(api, { defaults: { widths: { amount: 160 } } });
  return (
    <>
      <input value={chooser.search} onChange={(e) => chooser.setSearch(e.target.value)} />
      <ul>
        {chooser.items.map((item) => (
          <li key={item.id}>
            <button
              aria-label={item.moveLabel} // "Move Amount, position 3 of 9"
              onKeyDown={(e) => {
                if (e.key === "ArrowUp" && item.canMoveUp) chooser.move(item.id, -1);
                if (e.key === "ArrowDown" && item.canMoveDown) chooser.move(item.id, 1);
              }}
            />
            <label>
              <input
                type="checkbox"
                checked={item.visible}
                disabled={item.alwaysShown}
                onChange={(e) => chooser.setVisible(item.id, e.target.checked)}
              />
              {item.label}
            </label>
          </li>
        ))}
      </ul>
      <button disabled={!chooser.canReset} onClick={() => chooser.reset()}>
        Reset columns
      </button>
      <p role="status">{chooser.announcement}</p>
    </>
  );
};
```

- `items` (`ColumnChooserItem`) stand in the order of the screen: `zone` is `start`, `main` or `end`. A
  hidden column stands where it would appear.
- `move` goes one place within the zone, `moveTo(id, targetId, "before" | "after")` is a drop.
- `reset()` puts order, visibility, pins and widths back, as one change: to the grid's defaults, with
  `defaults` (`ColumnDefaults`) on top. A column whose definition says `hidden` needs no mention; one that only
  the initial state hides does.
- `alwaysShown` is true for a visible column that cannot be hidden: disable its checkbox. With `shownForItems` the
  reason is that [new items](../create-items/) need it.
- A refusal (`{ ok: false }`) has the words of the grid's messages, and `announcement` says it.
- `isLinked` marks the columns that a linked table shares.
- The types are `ColumnChooserModel` and `ColumnChooserOptions`; the props of the default one are
  `BMeshColumnChooserProps`.
- Keep the focus on the button that was moved: the browser drops it when the element changes its place.

## Acts without a component

| Function                                                    | What it does                                                                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `listColumns(api)`                                          | The columns in the order of the screen (`ColumnEntry[]`: `label`, `zone` (`ColumnZone`), `visible`, `alwaysShown`). |
| `showColumn(api, id, visible)`                              | Shows or hides; the focused cell moves to `neighbourOf(api, id)`.                                                   |
| `moveColumn(api, id, step)`, `canMoveColumn(api, id, step)` | One place towards the start (`-1`) or the end (`1`), past the next visible column; `"all"` counts hidden ones.      |
| `moveColumnTo(api, id, targetId, placement)`                | Next to another column of the zone.                                                                                 |
| `insertColumnAfter(api, afterId, hiddenId)`                 | Shows a hidden column right after another, in its zone, as one change.                                              |
| `resizeColumn(api, id, direction, options)`                 | One step narrower or wider (`ColumnWidthOptions`).                                                                  |
| `columnWidthFacts(api, id, options)`                        | The width on screen and what a step would give (`ColumnWidthFacts`).                                                |
| `resetColumns(api, defaults)`                               | The columns as they were at first.                                                                                  |
| `focusColumnHeader(api, root, id)`                          | Focuses a header cell once it is drawn, and scrolls it in.                                                          |
| `isSystemColumn(column)`                                    | Whether a column stays out of menus and choosers.                                                                   |

`useGridAnnouncer()` returns a function that says a message through the grid's live region. It works
inside `<BMesh.Root>`, for example in a header control.

## A toolbar

`useToolbarModel(api)` gives a toolbar what it shows, as data, and the acts. It renders again when a
filter, the search, the sort, the groups, the columns or the look change, never with the rows. Opening a popover
renders nothing of the grid.

```tsx
import {
  BMeshToolbarColumnFilter,
  BMeshToolbarCustomise,
  BMeshToolbarFilters,
  BMeshToolbarGroups,
  BMeshToolbarSearch,
  BMeshToolbarSort,
} from "@bmesh/base-ui";
import type { GridApi } from "@bmesh/core";
import { useToolbarModel } from "@bmesh/react";

const statuses = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
];

const Toolbar = ({ api }: { api: GridApi<Row> }) => {
  const model = useToolbarModel(api);
  return (
    <div role="toolbar" aria-label="Accounts">
      <BMeshToolbarSearch api={api} model={model} />
      <BMeshToolbarColumnFilter api={api} columnId="status" values={statuses} />
      <BMeshToolbarFilters api={api} model={model} />
      <BMeshToolbarGroups api={api} model={model} />
      <BMeshToolbarSort api={api} model={model} />
      <BMeshToolbarCustomise api={api} model={model} />
      <button
        disabled={model.exporting.isPending}
        onClick={() => model.exporting.run({ format: "csv" })}
      >
        Export
      </button>
    </div>
  );
};
```

- `BMeshToolbarColumnFilter` is a chip for the values of one column. Ticks write its column filter (`in`), one
  request each, so the Filters part, the chips and saved views know it. The button says "Status: Open", or
  "Status: 2" for more. `label` is the header of the column unless you give one.
- `BMeshToolbarClearFilters` is "Clear filters" alone, for a toolbar without the Filters part, which has its own.
- `useFocusToGrid(api)` is for a bar or panel of your own that goes away with an act inside it, such as Close. Give
  the ref that it returns to its element: when the focus was in there, the active cell of the grid gets it, and the
  tab stop of the grid when the row of that cell is gone. All the parts here do the same.
  It is there while a filter or a search is active; after the click the focus is in the grid.
- `BMeshToolbarPopover` is the button with its dialog that the parts use, for a chip of your own. Its props
  (`BMeshToolbarPopoverProps`) are `api`, `label` (the button), `title` (the name of the dialog) and `children`.

| Part of `ToolbarModel` | Data                                                                                                   | Acts                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------- |
| `filters`              | `items`, `columns` (`ToolbarFilter`: label and `clear`), `slots`, `hasUserFilter`, `count`, `isActive` | `clearAll`                        |
| `sorting`              | `levels` (`ToolbarSortColumn`: label, `direction`, `position`)                                         | `setDirection`, `remove`, `clear` |
| `grouping`             | `levels` and `available` (`ToolbarGroupColumn`)                                                        | `add`, `remove`, `clear`          |
| `search`               | `text`, as typed; `isAvailable`: the adapter can search                                                | `set`, `commit`                   |
| `look`                 | `rowHeight`, `banded`, `lines`, and whether an option of the grid controls them                        | `setRowHeight`, `set`             |
| `exporting`            | `formats`, `isPending`                                                                                 | `run`                             |

- `formats` are those that need no `buildContent`: what the server writes, and `csv` with
  [`blockExport()`](../export-print/). `exportFormatsOf(api)` has the same list without React.
- `clearAll` clears the filters and the search with one request. The `scope` slot stays.
- `items` (`ToolbarFilterItem`) lists everything that `count` counts, each with a `label` and `clear`.
- `slots` are the names of the filter slots that your app filled. Give them words with the options
  (`ToolbarModelOptions`): `useToolbarModel(api, { slotLabel: (slot) => words[slot] })`. Without them
  the list shows the name, so `quick:open` is "open".
- Sorts, filters and groups of hidden columns are listed too.
- Search needs the `querySurface` option; without it `set` returns an error.
- `run` writes one file at a time for each grid, and refuses a second one meanwhile. It returns the file. Save it with `downloadBlob`.
- When a button goes away with its own act, such as "Remove filter", the parts move the focus to the
  next control. Do the same in your own.
- Props of the parts: `BMeshToolbarPartProps`, `BMeshToolbarColumnFilterProps` and `BMeshToolbarCustomiseProps`. `BMeshColumnInsertProps`
  has the header context.
