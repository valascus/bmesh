---
"@bmesh/adapter-devextreme-datasource-loader": minor
"@bmesh/adapter-kit": patch
---

The DevExtreme adapter returns the sums over all rows of a grouped query too: it asks for a `totalSummary` beside the `groupSummary`, and gives them as `aggregates`, as the other adapters do. It declares `sorting.nulls: "db-default"`, because load options cannot say where nulls go; an app that knows its server can declare `"last"`.

An answer with status 200 that is no JSON, such as a login page, is an `adapter` error that is not repeated, also in `createFetchTransport`. Before, it was a `network` error. An answer that is JSON but no `LoadResultObject` is an `adapter` error too.
