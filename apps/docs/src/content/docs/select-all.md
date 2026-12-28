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
default (`narrow`), or it can follow the new filter (`follow`). See [Selection](../selection/)
for policies, counts and bulk actions.

## A banner above the grid

`useSelectionBanner(api)` says what a banner should show; `BMeshSelectAllBanner` of `@bmesh/base-ui` is one.
It renders when something that it returns changes.

```tsx
import { BMeshSelectAllBanner } from "@bmesh/base-ui";
import { BMesh, useSelectionBanner } from "@bmesh/react";

const Items = () => {
  const banner = useSelectionBanner(api);
  return (
    <>
      <BMeshSelectAllBanner context={banner} />
      <BMesh api={api} aria-label="Items" />
    </>
  );
};
```

It needs `capabilities.selectAllAcrossPages`. It shows when rows are ticked and the query has more rows than are
loaded, and after a select-all. It offers "Select all 1000" ("~1000" for an approximate count, "Select all
matching rows" without one), or "Clear selection" when every row is selected. A banner of your own reads
`visible`, `isAllMatching`, `canSelectAll`, `selectAllLabel`, `selectedCount`, `selectAll()` and `clear()` of
the `SelectionBannerContext`.

The banner of `@bmesh/base-ui` takes the context as `context` (`BMeshSelectAllBannerProps`). The hook returns a
`SelectionBannerContext`; its texts and count are a `SelectionBannerCopy` (`selectAllLabel`, `selectedCount`,
`selectedCountPrecision`). `cannotSelectAllReason` says why `canSelectAll` is false. It is for developers and is
not translated.
