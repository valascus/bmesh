---
"@bmesh/base-ui": minor
"@bmesh/core": minor
---

The range filter of `BMeshColumnFilterControl` refuses a start after its end, in words beside the fields; the filter that was in force stays. Before, "from 20 to 10" was sent and showed no rows. With one bound it is an open range now (`gte` or `lte`); before, it did nothing. An adapter without those operators gets no open range: the control says that both values are needed. The clear button empties the fields too.

Amounts are compared exactly, and one that a JS number cannot hold is sent as text instead of rounded. Dates are compared without a time zone.

New messages: `filter.rangeReversed` and `filter.rangeNeedsBoth`.
