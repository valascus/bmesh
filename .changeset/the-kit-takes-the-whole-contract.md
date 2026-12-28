---
"@bmesh/adapter-kit": minor
---

`createCallbackAdapter` takes every optional member of `Adapter`, such as `getGroupChildren`, `normaliseGroupKey`, `sourceId`, `getChildren` and the selection methods, and `exportRows` may answer a download or a job. Its capabilities take `pageSize`, `maxPageSize` and `exportSelectionFilter`, and `getRows` is told the `reason` of a request. A member that is not given is not on the adapter.

`createVersionPinnedAdapter` takes the same, reads the children of a group at the pinned version when `getGroupChildren` is given, passes on the `reason`, and `capabilities` may be partial or left out.
