---
"@bmesh/adapter-kit": minor
---

`createCallbackAdapter` takes every optional member of `Adapter`, such as `getGroupChildren`, `normaliseGroupKey`, `sourceId`, `getChildren` and the selection methods, and `exportRows` may answer a download or a job. Its capabilities take `pageSize`, `maxPageSize` and `exportSelectionFilter`, and `getRows` is told the `reason` of a request. A member that is not given is not on the adapter.

Each member that is given is used, also one that came with a spread of another adapter, such as `createCallbackAdapter({ ...inner, getRows })`. A wrapper that filters in `getRows` has to wrap or leave out `getGroupChildren`, `getRowIds`, `exportRows` and the selection methods: the grid uses them. `local` and `over` are never taken. A second argument of `createCallbackAdapter` says where the members are read, for an adapter that builds its own `getRows`.

`createVersionPinnedAdapter` takes the same, reads the children of a group at the pinned version when `getGroupChildren` is given, passes on the `reason`, and `capabilities` may be partial or left out. While its read is stale, the selection methods and `getChildren` are refused as `getRows` is; `exportRows` still runs.
