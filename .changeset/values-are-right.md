---
"@bmesh/core": minor
---

A total, a filter and a sort read a value as its cell shows it.

- **Sums** are of the field that the clause names. A total, a group sum or the sum of a selection could be of another column, whose id was the same word.
- **Amounts** as decimal text compare by every digit in filters, sorts, `min` and `max`, also next to numbers and in `number` columns: `"10"` comes after `"2"` and equals `10`. The least or the most of amounts of which one cannot be read is `unknown`.
- **Money** as text is shown with all its digits: `"12345678901234567.89"` was rounded.
- **Dates.** A filter with a day finds every row whose cell shows that day, for a `Date`, a time in ms and text with a time. Moments sort by the moment, whatever their time zone and when the clock changes. Text without a zone is that day everywhere.
- **`timeZone`** is new on the definition of a date column, and on a computed column: the zone of its moments in cells, filters, sorts and files. Default: the system's.

A `dateFormat.timeZone` of a column overlay still decides what the cells and files of one grid show. The adapter does not see it: development warns when it differs from the definition, because a day filter reads the day in the zone of the definition.
