---
title: Close summary progress cells
summary: Match bar, sign-off steps, Due column, money and variance cells from @bmesh/finance.
group: features
order: 19
---

The Close summary page shows how far each account has got with three composite cells. Each is a
pure caption helper (a function of the counts, the clock and the message catalog) plus a decorative bar.
The bar is `aria-hidden`; **the caption is the cell's accessible name**.

## Match bar: `SegmentBar`, `matchCaption`, `MatchCell`

```tsx
import { MatchCell, SegmentBar, matchCaption } from "@bmesh/finance";

matchCaption({ auto: 800, manual: 100, tagged: 40, untagged: 60, total: 1000 }).caption;
// "90% matched · 60 untagged · 40 tagged"

<MatchCell counts={{ auto: 800, manual: 100, tagged: 40, total: 1000 }} />;
```

`SegmentBar` is 4 x 80 px (`wide` makes it 160). The auto, manual and tagged parts are `flex-grow = count`;
a non-zero part is never narrower than 2 px; the untagged remainder is the empty track. If the parts add up
to more than `total` they are scaled to the bar and `onDiagnostic` fires.

Caption rules:

- The percent is floored. `">99% matched"` shows when the percent is 99 or more but not every item is matched;
  `100%` shows only when matched equals total.
- Untagged is listed before tagged, each only when above 0, numbers formatted for the locale.
- Matched excludes tagged items (OD-7, option A). Pass `countTaggedAsMatched: true` to count them.
- States replace the figure: `position` of `preparing` ("Preparing…"), `failed` ("Couldn’t be prepared"),
  `missing` ("Not prepared") or `noCheckpoint` ("No period-end checkpoint"), and a total of 0
  ("No items in the period").
- `sortValue` is the exact, un-floored percent (`null` when there is no figure, so a range filter excludes the
  row); `exportValue` and `searchText` are the caption.

## Sign-off: `StepBar`, `signOffCaption`, `SignOffCell`

`StepBar` draws one segment per step: done strong, the current step soft, the rest empty. Segments are
`flex: 1 1 0` with a 4 px minimum. With more than 16 steps (`MAX_STEP_BAR_SEGMENTS`) no bar is drawn and the
caption carries the figure.

`signOffCaption({ signOff, due, today | clock | overdue })` applies, in order: no workflow ("No sign-off
workflow"), returned ("Returned to preparer"), not prepared ("Overdue" when the due date has passed, else
"Not started"), then "Step n of N · {next}" (no name once complete).

## Due: `resolveDue`, `DueCell`, the clock

```tsx
import { DueCell, msUntilNextMidnight, resolveDue } from "@bmesh/finance";

const clock = { now: () => Date.now(), timeZone: "Europe/London" }; // injected, never read at module load
<DueCell due="2026-12-15" clock={clock} />; // "Overdue · 15/12/2026", warning tone
resolveDue({ due: "2026-12-15", clock }).sortValue; // "2026-12-15"
```

Give the same `clock` to `useGridApi` and declare the column with [`usesClock: true`](../columns/#what-a-column-says):
then the grid writes its cells again when the day changes. Outside a grid,
`setTimeout(refresh, msUntilNextMidnight(clock))` does it.

"Today" is the calendar date of `clock.now()` in `clock.timeZone`; a server `overdue` flag, when present,
wins. `nextMidnight(clock)` and `msUntilNextMidnight(clock)` follow DST days of 23 or 25 hours. Value roles:
`sortValue`, `filterValue`, `exportValue` and `copyValue` are the ISO date (`null` sorts last); `searchText`
is the displayed text, so both "overdue" and "15/12" match. `isoDateInZone` and `todayIso` expose the date maths.

## Money and variances: `MoneyCell`, `formatMoney`, `VarianceList`

`MoneyCell` takes the currency from the row, uses the currency's own decimals and formats decimal strings
without float arithmetic; a missing amount renders "–", never `0.00`. `VarianceList` renders server variances
(`FinanceVariance`): `(number, code)` uses the currency decimals, `(number, null)` uses 2 decimals, and
`(null, null)` (multi-currency) renders "—". `formatVariance` is the pure form. A negative amount has the minus
of money, U+2212, as in the `formatMoney` of core.

## Legends and messages

`MatchBarLegend` ("Key to the match bar") and `SignOffLegend` ("Key to the sign-off steps") are lists with
distinct accessible names. Every string comes from `financeProgressMessages` (`resolveFinanceMessage`,
`formatFinanceNumber`, `FINANCE_PROGRESS_MESSAGE_KEYS`); pass the grid's `messages` and `locale` as
`FinanceI18nOptions` to override or translate, with CLDR plural records.

## Export reference

```ts
import {
  // bars and caption helpers
  SegmentBar,
  StepBar,
  MAX_STEP_BAR_SEGMENTS,
  barToneClassName,
  matchCaption,
  signOffCaption,
  MatchCell,
  SignOffCell,
  DueCell,
  MatchBarLegend,
  SignOffLegend,
  // due and clock
  resolveDue,
  isOverdue,
  formatDueDate,
  isoDateInZone,
  todayIso,
  nextMidnight,
  msUntilNextMidnight,
  // money
  MoneyCell,
  formatMoney,
  VarianceList,
  formatVariance,
  // messages
  financeProgressMessages,
  FINANCE_PROGRESS_MESSAGE_KEYS,
  resolveFinanceMessage,
  formatFinanceNumber,
} from "@bmesh/finance";
import type {
  BarTone,
  DueCellProps,
  DueKind,
  DueOptions,
  FormatMoneyOptions,
  MatchCaption,
  MatchCaptionKind,
  MatchCaptionOptions,
  MatchCellProps,
  MatchCounts,
  MatchPosition,
  MoneyAmount,
  MoneyCellProps,
  OverdueInput,
  FinanceClock,
  FinanceI18nOptions,
  FinanceMessageKey,
  FinanceVariance,
  ResolvedDue,
  SegmentBarDiagnostic,
  SegmentBarProps,
  SignOffCaption,
  SignOffCellProps,
  SignOffInput,
  SignOffKind,
  SignOffState,
  StepBarProps,
  StepBarState,
  VarianceListProps,
} from "@bmesh/finance";
```
