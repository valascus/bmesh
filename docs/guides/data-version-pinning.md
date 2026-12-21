# Design note: data-version pinning (consistent reads while scrolling)

Status: implemented on `perf/grind-v1` (`@bmesh/adapter-kit` `createVersionPinnedAdapter`,
`@bmesh/react` `useVersionPinning`). Parity with another grid's `ItemsPage.version` /
`ItemsPageParam.version` / `isStale` / `reload` (`ItemsView/useItemsPages.ts`).

## Problem

A server-paged grid reads a large result in many requests: the first window, then blocks as the user
scrolls, then the children of expanded groups. If the data changes between those requests (a
finance run lands, another user matches items), rows read later come from a newer version than
rows read earlier: a row can appear twice, disappear, or a group's children can disagree with its
count. another grid avoids this by pinning every page of one scroll to the version of the first page, and by
telling the reader when that version is no longer available ("data moved on — Reload").

## Decision

Pinning lives **in the adapter layer**, as a wrapper, not in the grid core:

```ts
const pinned = createVersionPinnedAdapter<Row, string>({
  columns,
  capabilities,
  // Read at `version` (undefined = "current"); return the page and the version it was read at.
  getRows: (query, { signal, version }) => api.read(query, { signal, version }),
  // Optional: how the source says "that version is gone" (default: cause.kind === "stale-version").
  isStale: (error) => error.cause?.code === "VERSION_GONE",
});
const api = useGridApi({ adapter: pinned, getRowId });
const { stale, version, reload } = useVersionPinning(api, pinned);
// stale → show "The data changed since you started reading. Reload"; reload() unpins + refetches.
```

Semantics (each has a test in `version-pinning.test.ts` / `use-version-pinning.test.tsx`):

1. **Pin.** The first request after the pin is cleared reads the current version (`version:
undefined`); its response's version becomes the pin. Requests issued while that first request is in
   flight wait for it, so they can't read a different "current" version.
2. **Every later request** (scroll blocks, group children, refetch of a block) is sent with the pinned
   version.
3. **Unpin on a new question.** A change of the grid's canonical view query key (filter, sort, group,
   aggregations — `queryState.viewQueryKey`) clears the pin: a new question reads the current version,
   as another grid re-reads on a new `stableQueryKey`. Group-children queries don't unpin (they are part of
   the same read), which is why the wrapper follows the grid's key instead of hashing each request.
4. **Stale.** When the source refuses the pinned version (`isStale(error)`), or answers with a
   different version than the pin (defensive: never mix versions), the request fails with
   `GridError{ kind: "adapter", cause: { kind: "stale-version", pinned, actual? } }` and the wrapper
   enters `stale: true`. Rows already loaded stay on screen (the grid keeps its last good rows); no
   further request is sent at the old version.
5. **Reload** = `reset()` (clear pin and `stale`) + `api.refetch()`: one fresh read at the current
   version.
6. `exportRows` and `subscribe` pass through unchanged (an export is a new read of current data; live
   patches are the server's own deltas).

## Why not in core

- The core's fetch path is being rebuilt by the master plan (P1 split of `create-grid.ts`, P3
  `fetch/block-cache.ts` with the INV-3 epoch model and the `RequestScheduler`). A wrapper needs no
  change there and composes with whatever fetch policy lands.
- Versions are a source concern (MongoDB snapshot, an ETag, a finance run id). The grid only needs to
  know the result: rows, or a stale error.
- When P3 lands `GetRowsContext.reason`, the wrapper can unpin on `reason: "refresh"` instead of
  relying on `reload()`; and the master plan's §7.14 live/stale model (`live.mode: "defer"`, `stale`,
  `pendingCount`, `applyPending`) can surface `stale` through the same `stale` name. `markStale` /
  `applyPending` are deliberately not used here: they mean "live patches deferred", not "the pinned
  version is gone".

## Not done

- No new `GridErrorKind`: a stale read is `kind: "adapter"` with a typed cause and the exported guard
  `isStaleVersionError(error)`, so the core error union is unchanged.
- No grid-owned banner UI: `useVersionPinning` is headless; the app renders the banner (as another grid's
  `ItemsView` does).
