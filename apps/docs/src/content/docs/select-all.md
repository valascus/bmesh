---
title: Select all
summary: Header select-all across the filtered, virtualized result set.
group: features
order: 12
---

`api.selectAllMatching()` selects every row of the current query, loaded or not, in constant time
and without a request. Unticking a row afterwards records an exception. Ctrl/Cmd+A does the same in
one step.

It needs `capabilities.selectAllAcrossPages`. Without it, Ctrl/Cmd+A selects the loaded rows.

What happens to a select-all when the filter changes is the selection policy: it is dropped by
default (`narrow`), or it can follow the new filter (`follow`). See [Selection](./selection-v2.md)
for policies, counts and bulk actions.
