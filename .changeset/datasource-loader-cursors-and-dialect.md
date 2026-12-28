---
"@bmesh/adapter-devextreme-datasource-loader": minor
---

With cursor pages the adapter now answers cursors: before, only the first page could be read. It takes a `filterDialect` for a server that says a filter in another way, and `translateQuery` takes it as its second argument.
