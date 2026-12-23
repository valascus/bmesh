---
title: Finance cells
summary: Status badges, signed deltas and confidence bars from @bmesh/finance.
group: features
order: 18
---

`@bmesh/finance` draws three kinds of cell: a status badge, a signed difference and a confidence bar. It needs
`@bmesh/core`, `@bmesh/react` and React; the grid works without it. The bars and captions of a close summary are
on [their own page](../finance-progress/).

## Columns

`defineStatusColumn`, `defineDeltaColumn` and `defineConfidenceColumn` each return an entry for the `columns`
option. It goes on the column of the adapter with the same `id`, and gives it a `renderCell` and a
`formatValue`.

```tsx
import { defineConfidenceColumn, defineDeltaColumn, defineStatusColumn } from "@bmesh/finance";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/themes/light.css";
import "@bmesh/themes/finance.css";

const money = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });

const columns = [
  defineStatusColumn<Row>({
    id: "status",
    values: {
      matched: { tone: "success", label: "Matched" },
      review: { tone: "warning", label: "Needs review" },
      break: { tone: "danger", label: "Break" },
    },
  }),
  defineDeltaColumn<Row>({ id: "difference", format: (value) => money.format(value) }),
  defineConfidenceColumn<Row>({ id: "confidence" }),
];

const Matches = () => {
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    columns,
    rowClassName: (row) => (row.status === "break" ? "bmesh-row-break" : undefined),
  });
  return (
    <div data-bmesh-theme="light">
      <BMesh api={api} aria-label="Matches" />
    </div>
  );
};
```

| Factory                  | Value                | The cell                                                                            |
| ------------------------ | -------------------- | ----------------------------------------------------------------------------------- |
| `defineStatusColumn`     | a key of `values`    | The `label` in the `tone` of that key. An unknown value shows as it is, in neutral. |
| `defineDeltaColumn`      | a finite number      | ▲ or ▼ and the value, success above zero and danger below. Zero is neutral.         |
| `defineConfidenceColumn` | a number from 0 to 1 | A bar and a percentage. A value outside the range is taken as 0 or 1.               |

- `defineDeltaColumn` takes `invert` to swap success and danger, `tone` to fix one tone, and `format` for the
  text. Without `format` the number is written as JavaScript writes it, so give one for money.
- All three take an `id` and, if you like, a `header`. Their
  types are `DefineStatusColumnConfig`, `DefineDeltaColumnConfig` and `DefineConfidenceColumnConfig`.
- **Delta and confidence take numbers only.** A number written as text, such as an exact money amount, shows
  no value.
- `null` and `undefined` give an empty cell with the label "No value" (status and delta), and a confidence
  that is not a number gives an empty bar with "Unknown confidence". `NaN` and infinite deltas are "No value"
  too.
- `formatValue` is the text of the cell. An export holds the raw value unless it asks for
  `values: "formatted"`.

## Cells and helpers

The components are `StatusCell`, `DeltaCell` and `ConfidenceCell` (`StatusCellProps`, `DeltaCellProps`,
`ConfidenceCellProps`), for a `renderCell` of your own. They take `value`, `messages` and `locale`;
`StatusCell` also `values` (`StatusValues`, of `StatusValueConfig`), `DeltaCell` also `invert`, `tone` and `text`.

`resolveStatus`, `resolveDelta` and `resolveConfidence` give what a cell would show, without React:
`ResolvedStatus`, `ResolvedDelta` (with a `DeltaDirection`, and `ResolveDeltaOptions`) and
`ResolvedConfidence`. The tones are `FINANCE_TONES` (`FinanceTone`), the same five as those of actions;
`toneClassName(tone)` is `bmesh-cell-tone-…`.

## Words and styles

Each cell has a text for screen readers: the label, "Up {text}", "Down {text}", "No change {text}" or
"Confidence {percent}%". Replace them in the grid's `messages`, with the keys `finance.value.none`,
`finance.delta.up`, `finance.delta.down`, `finance.delta.none`, `finance.confidence.label` and
`finance.confidence.unknown`.

`@bmesh/themes/finance.css` draws the badges, arrows and bars with the tone tokens of the theme. The cells carry
class names and `data-bmesh-cell-finance-state`, and no colours of their own. The file also colours the row
classes `bmesh-row-break`, `bmesh-row-matched`, `bmesh-row-pending` and `bmesh-row-escalated`, which you set
with `rowClassName`.
