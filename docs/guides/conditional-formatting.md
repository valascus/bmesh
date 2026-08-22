# Conditional formatting

bmesh lets you drive cell and row appearance from data — without a renderer — using
class rules and inline styles. The logic is pure and framework-neutral (it lives in
`@bmesh/core`); `@bmesh/react` applies the result to the public semantic boxes; and
`@bmesh/themes` ships the colors for the reserved tone class names.

## Cell-level config (column overlay)

A column overlay (`ReactColumnOverlay<TRow>` / core `ColumnOverlay<TRow>`) carries three
optional cell-formatting fields:

| Field | Type | Notes |
| --- | --- | --- |
| `cellClassName` | `string` or `(value, row, ctx) => string \| undefined` | Static class, or a callback returning a class string (space-separated allowed). |
| `cellClassRules` | `{ [className]: (value, row, ctx) => boolean }` | Each class is added when its predicate returns `true`. |
| `cellStyle` | `CellStyleObject`, `(value, row, ctx) => CellStyleObject`, or an array of either | Inline style object(s); arrays merge left-to-right. |

All callbacks receive the **raw** cell value (not the formatted display string), the full
`row`, and a `FormatContext` (`{ locale, messages, now() }`).

## Row-level config (`createGrid` / `useGridApi`)

Row-level formatting is set on the grid options at creation (`createGrid`, `useGridApi`, or
the inline `<BMesh>` props):

| Option | Type | Notes |
| --- | --- | --- |
| `rowClassName` | `string` or `(row, ctx) => string \| undefined` | Static class or callback over the row. |
| `rowClassRules` | `{ [className]: (row, ctx) => boolean }` | Each class is added when its predicate returns `true`. |
| `rowStyle` | `CellStyleObject`, `(row, ctx) => CellStyleObject`, or an array of either | Inline style object(s); arrays merge left-to-right. |

Row callbacks receive the `row` and the `FormatContext` (no per-cell value).

## Reserved tone class names

bmesh reserves a closed five-tone set of class names for both cells and rows:

- `bmesh-cell-tone-danger`, `bmesh-cell-tone-success`, `bmesh-cell-tone-warning`,
  `bmesh-cell-tone-info`, `bmesh-cell-tone-neutral`
- `bmesh-row-tone-danger`, `bmesh-row-tone-success`, `bmesh-row-tone-warning`,
  `bmesh-row-tone-info`, `bmesh-row-tone-neutral`

`@bmesh/react` ships **only** these class names (zero color). Import
`@bmesh/themes/conditional.css` to supply their colors via the ADR-0010 tone tokens
(`--bmesh-tone-{danger,success,warning,info,neutral}-{bg,fg}`):

```ts
import "@bmesh/themes/conditional.css";
```

You are free to use your own class names instead and style them yourself; the tone names
are simply the batteries-included default.

## The host/box boundary (ADR-0014)

Conditional classes and styles are written to the **public semantic box** (`.bmesh-row`,
`.bmesh-pinned-row`, `.bmesh-cell`), never to the private `.bmesh-row-positioner` /
`.bmesh-pinned-row-positioner` virtualization hosts that own `transform`/`block-size`/
`position`/`inset`. Because the public box never holds virtualization geometry, arbitrary
consumer styles cannot corrupt scroll offsets or row reuse — there is no runtime denylist
and no silent property dropping. From ADR-0014:

> Conditional styles target the allocated presentation box. They may change appearance and
> inner layout, but do not resize virtual rows or columns. Use grid sizing APIs, detail
> rows, or a custom renderer for geometry changes.

## Worked example

This mirrors `apps/examples/src/basic.tsx`:

```ts
import "@bmesh/themes/conditional.css";

// Cell-level: column overlays applied via api.setColumnOverlays(...) in an effect.
const columnOverlays = [
  {
    id: "amount",
    cellClassRules: {
      "bmesh-cell-tone-danger": (value: unknown) => typeof value === "number" && value < 0,
    },
    cellStyle: (value: unknown) =>
      typeof value === "number" && value > 100_000 ? { fontWeight: 700 } : {},
  },
  {
    id: "score",
    cellClassRules: {
      "bmesh-cell-tone-warning": (value: unknown) => typeof value === "number" && value < 20,
    },
  },
] as const;

// Row-level: grid options.
const api = useGridApi<Row>({
  adapter,
  getRowId,
  rowClassRules: {
    "bmesh-row-tone-danger": (row: Row) => row.status === "hold",
  },
});

useEffect(() => {
  api.setColumnOverlays(columnOverlays as never);
}, [api]);
```

## Notes

- **`now()`-dependent rules** re-derive on the row's `subscribeRow` notification and on every
  re-render of the row — never via a wall-clock timer. A rule comparing against `ctx.now()`
  reflects the latest value at each of those points, not continuously.
- **Pinned summary rows** are static props rather than live cells: they re-derive through
  normal React diffing each time the pinned panel re-renders (no per-row subscription),
  which keeps them outside the live-patch tick path while still honoring conditional rules.
- **Group and detail row tinting** is a finance row-convention-class concern (e.g.
  `bmesh-row-{break,matched,pending,escalated}`), not a cell/row-rule concern. Conditional
  cell/row rules apply to data rows and pinned summary rows.
- The exported pure helpers (`deriveCellClasses`, `deriveRowClasses`, `deriveCellStyle`,
  `deriveRowStyle` from `@bmesh/core`) produce the same class/style output that the React
  composer applies, so export/Excel paths (Phase 15) can reuse them without drift.
