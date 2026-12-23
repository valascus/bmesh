---
"@bmesh/core": minor
---

Remove `api.getRowRangeIds`, which knew the loaded rows only. Use `selectRange(api, rowId)` to select a range, or `resolveRange` with two `rangeEndpoint`s for the ids alone.
