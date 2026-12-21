---
"@bmesh/core": minor
"@bmesh/adapter-devextreme-datasource-loader": patch
---

Add the v2 adapter/query contract types (master plan §7, additive and optional only): `Query.search`/`params`/`computedColumns`/`projection`, `SortClause.nulls`, `GroupClause.direction`, `AggregationClause.by`, `GetRowsResponse.aggregates`, capability flags (`search`, `projection`, `computedColumns`, `sorting.nulls`, `aggregations.byDimension`/`totalsDelivery`), `GridError` kinds `timeout`/`auth`/`forbidden`/`not-found` with `status`/`code`/`retryable`, the column value model on `ColumnDef`, `SelectionFilter`/`SelectionSummary`/`RowIdResolverCapability`, `ExportRequest` additions and `AdapterExportResult`/`ExportDataResult`. `FilterExpr` gains `false` and `id-in` nodes; the in-memory evaluator and canonical query key support them, and the DevExtreme loader translator rejects them explicitly.
