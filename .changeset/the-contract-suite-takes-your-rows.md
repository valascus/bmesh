---
"@bmesh/core": minor
"@bmesh/adapter-kit": minor
---

`adapterContract` takes your own rows, columns and expected ids as `options.data`. A check that does not apply to an adapter is reported as skipped, not as passed, and a flat adapter that declares no filtering passes. The export check reads a download and bytes, and skips a queued job. `@bmesh/adapter-kit/testing` has `groupContract` too.

The suite now fails an adapter that ignores the `offset`, one whose cursor comes a second time (before, such a check could run for ever), and, with `filter.notExported`, an export that has other rows than the filter finds. It takes cursors that stand on a row, as those of Relay do.
