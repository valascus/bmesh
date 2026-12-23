---
title: Migration
summary: Moving from a DevExtreme DataGrid or a hand-rolled table to bmesh.
group: reference
order: 80
---

## From DevExtreme DataGrid

Use `@bmesh/adapter-devextreme-datasource-loader` to speak the `DevExtreme.AspNet.Data`
`loadOptions`-over-HTTP protocol. The adapter translates bmesh's `Query` into `LoadOptions`
(range → skip/take, sort, the filter-array DSL, group, summaries) behind a `DataSourceLoaderStore`
seam, so an existing DevExtreme backend keeps working without server changes.

## From a hand-rolled table

1. Describe columns with `ColumnDef`.
2. Wrap your data source in `InMemoryAdapter` (client data) or a kit-built adapter (server data).
3. Render `<BMesh api={api} />` and opt into themes and controls.

The grid is headless first: step 3 already gives you sorting, filtering, virtualization, and
keyboard navigation. Themes and BaseUI controls are additive — see
[Headless vs batteries-included](../headless-vs-batteries/).
