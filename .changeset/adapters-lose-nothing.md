---
"@bmesh/adapter-rest": minor
"@bmesh/adapter-devextreme-datasource-loader": minor
"@bmesh/adapter-kit": minor
---

A part of a query that an adapter cannot send is refused with a `validation` error before the request, never left out.

- `flattenFilterParams` throws an `UnsupportedQueryError` for `or`, `not`, `false`, `id-in`, `null` in a comparison and two conditions with the same field and operator. Before, it left them out, and the server returned more rows than were asked for.
- The REST adapter refuses a second sort, sums by a dimension and computed columns that its capabilities do not declare, and values that JSON would lose (`undefined`, `NaN`, `bigint`). **An adapter with `sorting: { enabled: true }` alone takes one sort: declare `multi: true` if the server takes more.** `computedColumns` can be declared, and is sent then.
- The DevExtreme adapter sends the direction of groups (`desc`), which it lost before. It refuses `nulls: "first"`, a second sort without `multi`, sums by a dimension and computed columns. Operators that load options do not have are taken out of its capabilities, so that no control offers them.
- `compactLoadFilter` throws for the `"!"` of an empty filter, which it turned from "no row" into "every row".
- The sums over all rows arrive: `aggregates` of a REST answer, `summary` of a flat DevExtreme answer.
- New in `@bmesh/adapter-kit`: `UnsupportedQueryError`, `assertDeclaredParts` and `assertJsonFilter`.
