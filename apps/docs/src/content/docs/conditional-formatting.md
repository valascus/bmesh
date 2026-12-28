---
title: Conditional formatting
summary: Class rules and inline styles for cells and rows, the five tone classes, and when they are asked again.
group: features
order: 10
---

A cell or a row can look different because of its value, without a renderer. You give class names or
inline styles, fixed or as functions.

## Cells and rows

Cell rules go on a column of the `columns` option (a `ReactColumnOverlay`, `ColumnOverlay` in core), not on
the column definition of the adapter. Row rules are options of the grid.

```tsx
import { BMesh, useGridApi, type ReactColumnOverlay } from "@bmesh/react";
import "@bmesh/themes/light.css";
import "@bmesh/themes/conditional.css";

const columns: ReactColumnOverlay<Row>[] = [
  {
    id: "amount",
    cellClassRules: {
      "bmesh-cell-tone-danger": (value) => typeof value === "number" && value < 0,
    },
    cellStyle: (value) => ({
      fontWeight: typeof value === "number" && value > 100_000 ? 700 : 400,
    }),
  },
];

const Accounts = () => {
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    columns,
    rowClassRules: {
      "bmesh-row-tone-warning": (row) => row.status === "on-hold",
    },
  });
  return (
    <div data-bmesh-theme="light">
      <BMesh api={api} aria-label="Accounts" />
    </div>
  );
};
```

| Cell (column)    | Row (grid option) | What it takes                                                                                |
| ---------------- | ----------------- | -------------------------------------------------------------------------------------------- |
| `cellClassName`  | `rowClassName`    | A class name, or a function that returns one (or `undefined`). Spaces split it into several. |
| `cellClassRules` | `rowClassRules`   | `{ [className]: predicate }`. The class is there while the predicate is `true`.              |
| `cellStyle`      | `rowStyle`        | A style object, a function that returns one, or an array of both. Later entries win.         |

A function of a cell gets `(value, row, context)`; `value` is the raw value of the cell, not its text. A
function of a row gets `(row, context)`. The context is a `FormatContext`: `locale`, `messages` and `now()`.

The types of `@bmesh/core`, if you keep rules in a file of their own:

| Cells                                   | Rows                                  |
| --------------------------------------- | ------------------------------------- |
| `CellFormatConfig` (all three)          | `RowFormatConfig` (all three)         |
| `CellClassNameConfig`, `CellClassRules` | `RowClassNameConfig`, `RowClassRules` |
| `CellStyleConfig` of `CellStyleObject`  | `RowStyleConfig`                      |

A renderer of your own writes a value as the grid does with
`defaultFormatValue(value, row, column, context)`.

## When the rules are asked

A cell or a row with rules asks them again when its row changes (a live patch, a saved edit), and when the
locale or the messages change. Time alone does not ask them. A grid that shows a column with
`usesClock: true` asks them again when the day changes, without a request.

The cell rules of the `columns` option follow a new value of the option, and with `useGridApi` and `<BMesh>`
so do `rowClassName`, `rowClassRules` and `rowStyle`, without a request. A plain object or array that says the
same as before changes nothing. A function counts by its identity. When only functions are new, as with a rule
written inline, the rows on screen are written again and nothing is published: your page does not render for it.

## The five tones

`@bmesh/themes/conditional.css` colours these classes:

- `bmesh-cell-tone-danger`, `-success`, `-warning`, `-info`, `-neutral`
- `bmesh-row-tone-danger`, `-success`, `-warning`, `-info`, `-neutral`

The colours are the tone tokens of `light.css` and `dark.css` (`--bmesh-tone-danger-bg`, `-fg`, and so on).
With `tokens.css` alone the tones have no colour of their own. Import `conditional.css` after the theme. In
the shipped themes the colour of a hovered or selected row goes before a row tone. You can use your own class
names and your own CSS instead.

## Which rows and which elements

Rules apply to data rows, to child rows under them and to pinned rows. Group rows, detail rows and the totals
row get none. Exports and copies hold values, not classes or styles.

Classes and styles go on the public box, `.bmesh-row`, `.bmesh-pinned-row` or `.bmesh-cell`. The elements
that place rows on the screen are separate, so a style of yours cannot move a row or break the scrolling.

## Limits

- Change looks, not sizes. A rule that makes a row higher or a column wider is not seen by the grid, and long
  text can then run into the next cell. Use the grid options for sizes.
- A function runs for every cell or row on the screen, and again as above. Keep it cheap and free of side
  effects.

`deriveCellClasses`, `deriveCellStyle`, `deriveRowClasses` and `deriveRowStyle` of `@bmesh/core` give the same
classes and styles outside of the grid. The example `?example=conditional` of the examples app shows the rules.
