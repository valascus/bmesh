---
"@bmesh/core": minor
"@bmesh/react": patch
---

A `date` column shows values that are text, as most servers send them: `"2026-03-05"` in the locale of the grid. Before, a cell without a `formatValue` threw a `RangeError`. Text without a time zone is shown as that day in every time zone; text with one is a moment, as a `Date` is. Text that is no date is shown as it is.

The chip of a date filter shows the day that was picked also when the column has a `dateFormat.timeZone`.

Text without a time zone never names one, also with `timeStyle: "long"` or `timeZoneName`: "9:30:00 AM", not "9:30:00 AM UTC".
