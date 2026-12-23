---
title: State and URL sync
summary: Write the grid's state into the URL hash and read it back, with useUrlState or with the codec.
group: features
order: 14
---

`useUrlState` keeps sort, filters, grouping and column layout in the URL hash, so that a reload or a copied
link shows the same list. To save and share what a user sees as a named view, use [View state](../view-state/).

## In React

```tsx
import { BMesh, useGridApi, useUrlState } from "@bmesh/react";

const Accounts = () => {
  const api = useGridApi<Row>({ adapter, getRowId });
  useUrlState(api, { namespace: "accounts", history: "push" });
  return <BMesh api={api} aria-label="Accounts" />;
};
```

| Option (`UseUrlStateOptions`) | Default     | What it does                                                           |
| ----------------------------- | ----------- | ---------------------------------------------------------------------- |
| `namespace`                   | `"grid"`    | The name in the hash, `#accounts=…`. Give each grid of a page its own. |
| `history`                     | `"replace"` | `"push"` adds a history entry for each change.                         |
| `debounceMs`                  | `300`       | How long after the last change the URL is written.                     |
| `include`, `exclude`          | see below   | Which parts of the state are written.                                  |

What happens:

- When the grid mounts, the entry in the hash is applied before the first request.
- After a change of the state the hash is written. It is not written before something changes.
- On `popstate` and `hashchange` the entry is applied again.
- An entry that cannot be read or applied is removed from the URL, and the grid emits one warning,
  `state-url-restore-failed`, with a `reason`: `"oversize"`, `"version"`, `"decode"`, `"parse"` or
  `"apply"`. See [Diagnostics](../diagnostics/).

The entry is applied with `applyState(patch, { partial: true, onUnknownRef: "drop" })`. A column that is gone is
dropped from the sort, the grouping and the column layout. A filter on such a column is not dropped, because
that would show more rows: the whole entry is refused.

## The codec

`serializeState` and `deserializeState` of `@bmesh/core` are what the hook uses, for your own router or storage.

```ts
import { deserializeState, serializeState } from "@bmesh/core";

const text = serializeState(api.getState(), {
  include: ["sort", "filter", "columnFilters", "columns"],
});

const restored = deserializeState<Row>(text);
if (restored.ok) api.applyState(restored.value, { partial: true, onUnknownRef: "drop" });
```

- The text is base64url of versioned JSON. `Date` and `bigint` values keep their type.
- `deserializeState` also reads standard base64.
- `deserializeState` never throws. Text over `MAX_SERIALIZED_STATE_LENGTH` (65,536 characters), an unknown
  version or anything that is not such a text is an error result. `serializeState` throws for a value that
  cannot be written, such as a function in a filter.
- The parts are `StateFieldKey`: `columns`, `sort`, `filter`, `columnFilters`, `groupBy`, `aggregations`,
  `expandedGroups`, `expansionDefaults`, `collapsedGroups`, `expandedDetail` and `selection`.
  `DEFAULT_STATE_PROJECTION` is all of them without `selection` and `expandedDetail`. `exclude` is applied
  after `include`.
- `getDefaultState(columns)` makes an empty state for the normalised columns. `stateEquals(a, b)` compares two
  states.

## Saved states

`api.getState()` returns the current version of the state. `applyState` and `initialState` also take older
ones: `PersistedGridState` is `GridStateV1`, `GridStateV2` or `GridStateV3`. `migrateGridState(state)` makes
the current one, if your code stores states and wants to read them. Sums that an older state names are dropped.

| Type                      | What it is                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------- |
| `ClearableGridStatePatch` | What `applyState(patch, { partial: true })` takes: any field, or `undefined` to clear it.    |
| `ApplyStateOptions`       | `partial`, and `onUnknownRef`: `"error"` or `"drop"`.                                        |
| `SerializeStateOptions`   | `include` and `exclude` of `serializeState`.                                                 |
| `GridStateSelection`      | The selection as a saved state holds it.                                                     |

## Limits

- The state has no search, filter slots, params, computed columns or density. [View state](../view-state/) holds
  filter slots, computed columns and density.
- At present, Back does not undo everything. An entry is applied as a patch: a filter or a grouping that the
  older entry does not name stays. A URL without the entry changes nothing.
- At present the hook writes `history.state` as `null`. A router that keeps its own data there loses it.
- The hook reads the whole hash as `name=value` pairs. It does not work beside a router that keeps the page in
  the hash (`#/items`).
- A filter value is written into the URL as it is, only encoded. Do not filter on secrets. A column with
  `sensitive: true` gives a console warning in development when its filter is written; nothing is removed.
