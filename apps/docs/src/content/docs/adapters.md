---
title: Adapters
summary: The Adapter contract, the adapter kit, and the shipped REST/DevExtreme adapters.
group: features
order: 16
---

An adapter connects a grid to your data. It has `columns`, `capabilities` and `getRows(query, context)`. The
grid builds the `query` (range, filter, sort, grouping) and passes a `signal` in the context. `getRows` returns
a result and not a bare value: `ok` with a response, or an error with a `GridError`. A response is
`{ kind: "flat", rows }` or `{ kind: "grouped", groups }`, with `totalCount` when you know it.

`capabilities` says what the server can do. The grid offers no control for what is not there, and sends no query
that needs it.

| Adapter                         | Package                                       | For                                    |
| ------------------------------- | --------------------------------------------- | -------------------------------------- |
| `useLocalRows`                  | `@bmesh/react`                                | Rows that a component holds            |
| `InMemoryAdapter`               | `@bmesh/core`                                 | Rows that the browser holds            |
| `createCallbackAdapter`         | `@bmesh/adapter-kit`                          | Any source, one function per operation |
| `createRestAdapter`             | `@bmesh/adapter-rest`                         | A JSON endpoint                        |
| `createDataSourceLoaderAdapter` | `@bmesh/adapter-devextreme-datasource-loader` | DevExtreme DataSourceLoader over HTTP  |

Make the adapter outside of your component, or in a `useState` initialiser: a new adapter object is a new
source, and the grid reads it again.

## Rows of a component

```tsx
import { BMesh, useLocalRows } from "@bmesh/react";

const Rows = ({ rows }: { rows: readonly Row[] }) => {
  const adapter = useLocalRows({ rows, columns, getRowId });
  return <BMesh adapter={adapter} columns={columns} getRowId={getRowId} aria-label="Rows" />;
};
```

`useLocalRows` makes one `InMemoryAdapter` for each mount. A new `rows` array is compared with the one before, and the
grid shows what changed. It is never a new source: the selection, the open groups and the scroll stay, and equal rows in a
new array ask for nothing. Change rows by making a new array; one that is changed in place is not seen.

- `UseLocalRowsOptions` are the [options of `InMemoryAdapter`](#what-an-adapter-says-and-returns). Only `rows` is followed. `columns`,
  `getRowId` and the others are read once. When the columns become another schema, the console says so in development:
  give the component a new `key` with them. Headers, widths and renderers may change: the grid takes those from its own
  `columns`.
- Rows without an id of their own (see below) are refused. The grid shows what is wrong with them as the error of the
  reads that follow, and keeps the rows that it has. The next good `rows` end it.
- A grid on a server does not have the code of the in-memory adapter.

## A function of your own

```ts
import { createCallbackAdapter } from "@bmesh/adapter-kit";
import { ok, type ColumnDef } from "@bmesh/core";

const columns: ColumnDef<Row>[] = [{ id: "amount", field: "amount", type: "number" }];

const adapter = createCallbackAdapter<Row>({
  columns,
  capabilities: { totalCount: "exact", sorting: { enabled: true, multi: false } },
  getRows: async (query, { signal }) => {
    const page = await fetchPage(query.range, query.sort, signal);
    return ok({ kind: "flat", rows: page.rows, totalCount: page.total });
  },
});
```

Its config (`CallbackAdapterConfig`) takes `columns`, `capabilities`, `getRows` and whatever else of `Adapter` the
source has. A method is on the adapter only when you give it, and the grid asks whether it is there. Each member that
is given is used, also one that came with a spread: see [Around another adapter](#around-another-adapter). Only
`local` and `over` are never taken: they are the grid's own marks. For an adapter on top of this one, which builds
`getRows` from a config of its own, a second argument says where the members are read, and what their `this` is.

| Member                                                         | What it is for                                                 |
| -------------------------------------------------------------- | -------------------------------------------------------------- |
| `getGroupChildren`                                             | The children of one group, see [Paging groups](#paging-groups) |
| `normaliseGroupKey`                                            | The group key of a row, when it is not the value of the field  |
| `getRowIds`, `countSelection`, `summariseSelection`, `matches` | [Selection](../selection/) beyond the loaded rows              |
| `exportRows`                                                   | An export of the server: a file, a download or a queued job    |
| `subscribe`                                                    | [Live changes](../live-updates/)                               |
| `getChildren`, `childCount`                                    | The lines of a row                                             |
| `sourceId`                                                     | The data behind the adapter, for a saved selection             |

`getRows` and `exportRows` get `{ signal, reason }`: `reason` says why the grid asks. `getRows`, `getGroupChildren`
and `exportRows` are not called when the signal is aborted already. Capabilities that you leave out are off: no
filtering, no sorting, no grouping, no count, offset pages (`CallbackCapabilitiesInput`, filled in by
`resolveCapabilities`). `pageSize`, `maxPageSize` and `exportSelectionFilter` are declared there too.

## Around another adapter

A wrapper that changes what `getRows` reads, such as one that shows the open rows only, has to change every other read
of rows the same way, or to leave that member out. Do not spread the other adapter into the config: the grid opens a
group by `getGroupChildren` when it is there, ticks a range by `getRowIds` and exports by `exportRows`, and none of
them would know of your filter. Name what you pass on:

```ts
import { createCallbackAdapter } from "@bmesh/adapter-kit";
import type { FilterExpr } from "@bmesh/core";

const open: FilterExpr<Row> = {
  kind: "predicate",
  predicate: { field: "status", op: "eq", value: "open" },
};
const openOnly = <TQuery extends { filter?: FilterExpr<Row> }>(query: TQuery): TQuery => ({
  ...query,
  filter: query.filter ? { kind: "and", children: [open, query.filter] } : open,
});

const { getGroupChildren, getRowIds, normaliseGroupKey } = inner;

const onlyOpen = createCallbackAdapter<Row>({
  columns: inner.columns,
  // No export of the server: `exportRows` is left out.
  capabilities: { ...inner.capabilities, exportFormats: [] },
  getRows: (query, context) => inner.getRows(openOnly(query), context),
  // It reads no rows. Bound to `inner`, as a method of a class needs it.
  ...(normaliseGroupKey && { normaliseGroupKey: normaliseGroupKey.bind(inner) }),
  ...(getGroupChildren && {
    getGroupChildren: (request) =>
      getGroupChildren.call(inner, { ...request, query: openOnly(request.query) }),
  }),
  ...(getRowIds && {
    getRowIds: (request) => getRowIds.call(inner, { ...request, query: openOnly(request.query) }),
  }),
  // Left out: `countSelection`, `summariseSelection` and `matches`, which would count the other rows too,
  // and `subscribe`, which tells of them.
});
```

## Only what is declared is asked for

The grid checks its query before it sends anything: against the columns, against `groupable` and against the
capabilities. Nothing is guessed from what your function does, so an adapter that sorts, filters, groups or sums has to
say so.

| What does not fit                                                                                                               | What happens                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A setter: `setSort`, `setFilter`, `setColumnFilter`, `setGroupBy`, `setAggregations`, `setFilterSlot`, `setSearch`, `setParams` | It returns a `validation` error whose message names the capability to declare, or the field. The grid stays as it is, and nothing is requested.                                                                |
| A state: `initialState`, `applyState`, an entry of the URL                                                                      | Each clause that does not fit is left out, and `events.warning` names it; the rest is asked for. `applyState(state, { onUnknownRef: "error" })` refuses the state instead.                                     |
| A saved view                                                                                                                    | The same, in `dropped` of the result. See [View state](../view-state/).                                                                                                                                        |
| The query of a grid that gets another adapter (`setAdapter`)                                                                    | As for a state, but for what the app restricts: `params`, and every slot except `user` and `quick:*`. When one of those does not fit, the swap is refused and nothing changes. See [Lifecycle](../lifecycle/). |

The filter of `setFilter` is one clause, and so is each slot: half a filter would say something else. It is the filter of
the user: a state or a swap may drop it. **What the app restricts, such as the rows of one tenant, belongs in the slot
`scope`** ([Filter slots](../query-surface/#filter-slots)), which is never dropped, and on the server. While nobody
listens to `events.warning`, a clause that is left out is said on the console. The menus and the toolbar offer the same:
no sort, no operator, no group and no search box that the grid would refuse.

- An adapter that sorts by one column declares `sorting: { enabled: true, multi: false }`. `setSort` refuses a second one;
  a state keeps its first.
- A filter names a column: by its `field`, its `id` or its `serverKey`. To filter a server by a field that no column
  shows, declare a column for it with `hidden: true`. `setFilter` may ask a server for every operator in
  `filtering.operators`; a slot, a column filter and rows in memory also go by the type of the column and its
  `filterOperators`.
- `params` need an adapter that sends them. One that answers from the rows in memory (`InMemoryAdapter`) cannot use them.
- Rows can be grouped by every column with a `field`, but for amounts (`currency`) and `custom` columns: those need
  `groupable: true`, also in a `ComputedColumnDef`. `isGroupable(column)` says what holds.

## REST

```ts
import { createRestAdapter } from "@bmesh/adapter-rest";
import type { ColumnDef } from "@bmesh/core";

const columns: ColumnDef<Row>[] = [{ id: "amount", field: "amount", type: "number" }];

const adapter = createRestAdapter<Row>({
  url: "/api/items",
  columns,
  capabilities: { totalCount: "exact", sorting: { enabled: true, multi: true } },
  headers: () => ({ authorization: `Bearer ${readToken()}` }),
});
```

- A page without filter, grouping and sums is a `GET` with `skip`, `take` and `sort` (JSON) in the URL.
  Anything else is a `POST` with a JSON body: `skip` and `take` (or `range` for cursors), `filter`, `sort`,
  `groupBy` and `aggregations`.
- **Search.** With `capabilities: { search: { fields: "any" } }` the body has `search`: `text`, `fields` and `mode`, or
  what `encodeSearch` makes of them. Without it the grid sends a search as a filter (`contains`), and refuses one when
  the adapter has no such filter.
- **Params.** The body has `params` as `encodeParams` maps them: `encodeParams: (params) => params` sends them as they
  are. Without it a query with `params` gives a `validation` error, and nothing is requested.
- The answer is `{ rows, totalCount? }`, or `{ groups, groupCount?, totalCount? }` for a grouped query, with
  `nextCursor` and `prevCursor` for cursor pages (`mode: "cursor"`), and `pinnedTop` and `pinnedBottom` for rows that
  stay above and below, with `capabilities.pinnedRows`.
- The config takes the other members of `Adapter` too, as `createCallbackAdapter` does: `exportRows`, `subscribe`,
  `sourceId`, the selection methods and so on. They are yours: `fetch`, `headers` and `timeoutMs` are not applied to
  them. Their `this` is the config, as that of `headers` is.
- `RestAdapterConfig` can replace each step: `planRequest`, `encodeFilter`, `mapResponse`, `fetch`. A
  `planRequest` of your own gets the whole query, with the search and the params: nothing is refused for it then. The default plan that it may
  call leaves `params` out unless `encodeParams` is set, so a plan of your own can add them to the URL.
- A status that is not a success and a failed request are errors of the result. After `timeoutMs` it is a `timeout`
  error with `retryable: true`; an abort is `aborted`.

To change a step of the REST adapter and keep the rest, call the default from yours. `planRequest` gets a
`PlanRequestContext` (`url`, `encodeFilter`) and returns a `RequestPlan` (`method`, `url`, `headers`, `body`).
`defaultEncodeFilter` sends the filter as it is. `defaultMapResponse(raw, query)` reads the answer into a
`RestResponseEnvelope` (`rows` or `groups`, the counts and cursors, and `aggregates`: the sums over all rows).

`flattenFilterParams(filter)` turns a filter into parameters such as `filter.status.eq=open`, for a server that reads
no body. It takes one condition, or an `and` of them, and joins a list with commas; `eq null` is sent as
`isNull`. For anything else it throws an
`UnsupportedQueryError`: `or`, `not`, `false`, `id-in`, `null` in a comparison such as `gt`, a comma within a list, and two conditions
with the same field and operator. Thrown in a `planRequest` or `encodeFilter`, it is the `validation` error of the
answer, and nothing is requested.

## What an adapter cannot send

A part of a query that an adapter cannot send is refused before the request, with a `validation` error. Left out, a
filter would give more rows than the user asked for.

| Part of the query                         | REST, without a `planRequest` of your own        | DevExtreme                            |
| ----------------------------------------- | ------------------------------------------------ | ------------------------------------- |
| `and`, `or`, `not`                        | sent                                             | sent                                  |
| `false`, `id-in`                          | sent                                             | refused                               |
| `between`, `in`, `notIn`                  | sent                                             | refused, and not offered              |
| `null` as a value                         | sent                                             | sent                                  |
| `undefined`, `NaN`, a `bigint` as a value | refused                                          | refused                               |
| a second sort                             | sent with `sorting.multi`                        | sent with `sorting.multi`             |
| `nulls: "first"` of a sort                | sent, but not with `sorting.nulls: "db-default"` | refused                               |
| the direction of a group                  | sent                                             | sent                                  |
| sums by a dimension (`by`)                | sent with `aggregations.byDimension`             | refused, and not offered              |
| a search                                  | sent with `search`                               | sent with `search` and `encodeSearch` |
| `params`                                  | sent with `encodeParams`                         | sent with `encodeParams`              |
| computed columns                          | sent with `computedColumns`                      | refused, and not offered              |

`sent with` names the capability that has to be declared; without it the part is refused. The DevExtreme column is that
of the stock dialect: see `filterDialect` below. For an adapter of your own,
`@bmesh/adapter-kit` has `assertDeclaredParts(query, capabilities)` for the last rows of the table and
`assertJsonFilter(filter)` for values that JSON would lose. Both throw an `UnsupportedQueryError`; throw it as well for
what your server cannot do, and answer with `gridError("validation", message)`.

## DevExtreme DataSourceLoader

```ts
import {
  createDataSourceLoaderAdapter,
  createHttpDataSourceLoaderStore,
} from "@bmesh/adapter-devextreme-datasource-loader";
import type { ColumnDef } from "@bmesh/core";

const columns: ColumnDef<Row>[] = [{ id: "amount", field: "amount", type: "number" }];

const adapter = createDataSourceLoaderAdapter<Row>({
  store: createHttpDataSourceLoaderStore({ url: "/api/items/load" }),
  columns,
  capabilities: { totalCount: "exact", sorting: { enabled: true, multi: true } },
});
```

The query becomes `LoadOptions`; the store posts them as JSON and reads the `LoadResultObject`. A
`DataSourceLoaderStore` of your own replaces the HTTP one. A filter that cannot be said in this form is a
`validation` error, never left out.

Load options have no place for a search or `params`. `encodeSearch` and `encodeParams` of the config
(`DataSourceLoaderAdapterConfig`) say which fields your server takes for them; the result (`LoadOptionsAddition`) is
added to the load options. Without `encodeSearch` the grid sends a search as a filter, also when
`capabilities.search` is declared. Without `encodeParams` a query with `params` gives a `validation` error.

```ts
import {
  createDataSourceLoaderAdapter,
  createHttpDataSourceLoaderStore,
} from "@bmesh/adapter-devextreme-datasource-loader";

const adapter = createDataSourceLoaderAdapter<Row>({
  store: createHttpDataSourceLoaderStore({ url: "/api/items/load" }),
  columns,
  capabilities: { search: { fields: "any" } },
  encodeSearch: ({ text, fields }) => ({ searchValue: text, searchExpr: fields }),
  encodeParams: (params) => ({ userData: params }),
});
```

The adapter declares `sorting.nulls: "db-default"`: load options cannot say where nulls go. Declare `"last"` if your
server puts them there. The sums over all rows (`totalSummary`) come with a flat and with a grouped answer.

After `timeoutMs`, of the adapter or of the HTTP store, the answer is a `timeout` error with `retryable: true`.

With `capabilities.pagination: "cursor"` the adapter makes the cursors itself: they hold the offset, so the server
needs no change. Rows that the answer has as `pinnedTop` and `pinnedBottom`, fields of your server's own, are kept above
and below the list with `capabilities.pinnedRows`. A server that says a filter in another way is given by
`filterDialect`, see [DevExtreme loadOptions filters](#devextreme-loadoptions-filters).

The config is a `DataSourceLoaderAdapterConfig`: `store`, `columns`, `capabilities`, `timeoutMs`, `filterDialect`,
`encodeSearch`, `encodeParams` and the other members of `Adapter`, as for `createCallbackAdapter`. The HTTP
store takes `HttpDataSourceLoaderStoreOptions`: `url`, `fetch`, `headers` and `timeoutMs`. It throws a
`DataSourceLoaderHttpError` (`status`, `body`) for a status that is not a success; a store of your own can do
the same, and the adapter then maps the status.

A store of your own that does not speak JSON over HTTP can use the two translations: `translateQuery(query, dialect?)`
gives the `LoadOptions`, and `mapResult(result, query)` the response of the grid. The parts of the options are
`SortDescriptor` (`selector`, `desc`), `GroupDescriptor` (also `isExpanded`), `SummaryDescriptor` (`selector`,
`summaryType`, a `SummaryType`) and the filter array `LoadFilter`. A grouped answer is made of `GroupItem`
(`key`, `count`, `summary`, `items`); `isGroupItem(item)` tells one from a row.

## TanStack Query

An app that reads through [TanStack Query](https://tanstack.com/query) can put its `QueryClient` behind `getRows`. The
grid has its own cache of rows and asks only when it wants the answer of the server: after a change of sort or filter,
for a page that it does not have, on a refresh. So give it no second cache: `staleTime: 0`.

```ts
import { createCallbackAdapter, mapRequestError } from "@bmesh/adapter-kit";
import { err, ok, type ColumnDef } from "@bmesh/core";
import type { QueryClient } from "@tanstack/react-query";

const columns: ColumnDef<Order>[] = [{ id: "amount", field: "amount", type: "number" }];

let adapters = 0;

const createOrdersAdapter = (queryClient: QueryClient) => {
  // A number for each adapter: no grid waits for, cancels or gets a page of another one.
  const adapter = (adapters += 1);
  return createCallbackAdapter<Order>({
    columns,
    capabilities: { totalCount: "exact", sorting: { enabled: true, multi: true } },
    getRows: async (query, { signal }) => {
      const queryKey = ["orders", adapter, query];
      // What the grid gives up is cancelled, so that the next one asks the server again.
      const cancel = () => void queryClient.cancelQueries({ queryKey, exact: true });
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const page = await queryClient.fetchQuery({
          queryKey,
          queryFn: (context) => fetchOrders(query, context.signal),
          staleTime: 0,
          retry: false,
          // Asked also while the browser says that it is offline: the grid gets an error, and does not
          // wait for ever.
          networkMode: "always",
        });
        return ok({ kind: "flat", rows: page.rows, totalCount: page.total });
      } catch (cause) {
        return err(mapRequestError(cause, { caller: signal }));
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    },
    // `invalidateQueries({ queryKey: ["orders"] })`, anywhere in the app, reads the grid again.
    subscribe: ({ onInvalidate }) => {
      // A marker that holds nothing. TanStack Query announces an invalidation only of a query that is
      // valid, so a page of the grid cannot serve: it may be gone, or still invalid while it is read.
      const marker = ["orders", "changes"];
      queryClient.setQueryDefaults(marker, { gcTime: Infinity, queryFn: () => 0 });
      queryClient.setQueryData(marker, 0);
      return queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "invalidate") return;
        if (event.query.queryKey[0] !== "orders" || event.query.queryKey[1] !== "changes") return;
        queryClient.setQueryData(marker, 0);
        onInvalidate?.();
      });
    },
  });
};
```

Make one for each grid, once: `const [adapter] = useState(() => createOrdersAdapter(queryClient))`. Several
invalidations at once read a grid once. `queryClient.clear()` and `removeQueries` over `["orders"]` remove the marker
too: make a new adapter after them.

## GraphQL

A GraphQL server answers `200` also when it failed, and half of a page is not a page: `errors` in the answer is an error
of the result. A filter that the server cannot say is refused, never left out.

```ts
import {
  assertJsonFilter,
  createCallbackAdapter,
  mapHttpError,
  mapRequestError,
  UnsupportedQueryError,
} from "@bmesh/adapter-kit";
import {
  err,
  gridError,
  ok,
  type AdapterResult,
  type ColumnDef,
  type FilterExpr,
} from "@bmesh/core";

const columns: ColumnDef<Order>[] = [
  { id: "status", field: "status", type: "string" },
  { id: "amount", field: "amount", type: "number" },
];

async function request<TData>(
  query: string,
  variables: object,
  signal: AbortSignal | undefined,
): Promise<AdapterResult<TData>> {
  try {
    const response = await fetch("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
      ...(signal && { signal }),
    });
    if (!response.ok) return err(mapHttpError({ status: response.status }, undefined));
    const body = (await response.json()) as { data: TData; errors?: { message: string }[] };
    const failed = body.errors?.[0];
    return failed ? err(gridError("adapter", failed.message, body.errors)) : ok(body.data);
  } catch (cause) {
    return err(mapRequestError(cause, { caller: signal }));
  }
}

/** The filter input of the server, such as `{ status: { eq: "open" } }`. */
const where = (filter: FilterExpr<Order>): object => {
  switch (filter.kind) {
    case "and":
    case "or":
      return { [filter.kind]: filter.children.map(where) };
    case "not":
      return { not: where(filter.child) };
    case "predicate": {
      assertJsonFilter(filter);
      const { field, op, value } = filter.predicate;
      return { [field]: { [op]: value } };
    }
    default:
      throw new UnsupportedQueryError(`The server has no "${filter.kind}" filter.`, filter);
  }
};

const byOffset = createCallbackAdapter<Order>({
  columns,
  capabilities: {
    totalCount: "exact",
    sorting: { enabled: true, multi: true },
    // `or` of `contains` is what a search becomes.
    filtering: { enabled: true, operators: ["eq", "contains"] },
  },
  getRows: async ({ range, sort, filter }, { signal }) => {
    if (range.kind !== "offset")
      return err(gridError("validation", "This server pages by offset."));
    let input: object | undefined;
    try {
      input = filter && where(filter);
    } catch (cause) {
      return err(gridError("validation", "The filter cannot be sent.", cause));
    }
    const result = await request<{ orders: { totalCount: number; nodes: Order[] } }>(
      `query ($offset: Int!, $limit: Int!, $orderBy: [OrderSort!], $where: OrderWhere) {
        orders(offset: $offset, limit: $limit, orderBy: $orderBy, where: $where) {
          totalCount
          nodes { id status amount }
        }
      }`,
      { offset: range.offset, limit: range.limit, orderBy: sort, where: input },
      signal,
    );
    if (!result.ok) return result;
    const { nodes, totalCount } = result.value.orders;
    return ok({ kind: "flat", rows: nodes, totalCount });
  },
});
```

With cursors, in the form of a Relay connection, declare `pagination: "cursor"`. `direction` says on which side of the
cursor the page is, and the answer says which cursors go on:

```ts
import { createCallbackAdapter, mapRequestError } from "@bmesh/adapter-kit";
import { err, gridError, ok, type ColumnDef } from "@bmesh/core";

interface Connection {
  edges: { node: Order }[];
  pageInfo: {
    startCursor: string | null;
    endCursor: string | null;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

const columns: ColumnDef<Order>[] = [{ id: "amount", field: "amount", type: "number" }];

const byCursor = createCallbackAdapter<Order>({
  columns,
  capabilities: { pagination: "cursor", sorting: { enabled: true, multi: true } },
  getRows: async ({ range, sort }, { signal }) => {
    if (range.kind !== "cursor")
      return err(gridError("validation", "This server pages by cursor."));
    const { cursor, direction, limit } = range;
    const isForward = direction === "next";
    let page: Connection;
    try {
      const response = await fetch("/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: `query ($first: Int, $after: String, $last: Int, $before: String, $orderBy: [OrderSort!]) {
            orders(first: $first, after: $after, last: $last, before: $before, orderBy: $orderBy) {
              edges { node { id amount } }
              pageInfo { startCursor endCursor hasNextPage hasPreviousPage }
            }
          }`,
          variables: {
            ...(isForward ? { first: limit, after: cursor } : { last: limit, before: cursor }),
            orderBy: sort,
          },
        }),
        ...(signal && { signal }),
      });
      const body = (await response.json()) as { data?: { orders: Connection }; errors?: unknown };
      if (!response.ok || body.errors || !body.data) {
        return err(gridError("adapter", "The server refused the query.", body.errors));
      }
      page = body.data.orders;
    } catch (cause) {
      return err(mapRequestError(cause, { caller: signal }));
    }
    const { startCursor, endCursor, hasNextPage, hasPreviousPage } = page.pageInfo;
    // A server may say "no" about the side that it was not asked about: a cursor came from there.
    const hasNext = isForward ? hasNextPage : cursor !== undefined;
    const hasPrevious = isForward ? cursor !== undefined : hasPreviousPage;
    return ok({
      kind: "flat",
      rows: page.edges.map((edge) => edge.node),
      ...(hasNext && endCursor !== null && { nextCursor: endCursor }),
      ...(hasPrevious && startCursor !== null && { prevCursor: startCursor }),
    });
  },
});
```

The cursors are the server's: the grid hands `nextCursor` back for the page after, and starts without one after a
change of sort or filter.

## Check your adapter

`adapterContract` of `@bmesh/core/testing` (also `@bmesh/adapter-kit/testing`) holds an adapter against the contract,
in a test file. Give it your own rows and columns, and the ids that you expect of them (`ContractData`). What the
adapter does not declare or have, and what you give nothing for, is reported as skipped, not as passed.

```ts
import { adapterContract } from "@bmesh/core/testing";

adapterContract("orders", () => nextAdapter, {
  data: {
    // What the adapter holds, in the order in which it gives them without a sort. Three rows or more.
    rows: [
      { id: "1", status: "open", amount: 30, reference: "a" },
      { id: "2", status: "paid", amount: 10, reference: "b" },
      { id: "3", status: "open", amount: 20, reference: "c" },
    ],
    columns,
    getRowId,
    // Some rows meet it and some do not; their ids in the order of `sort`.
    filter: {
      where: { kind: "predicate", predicate: { field: "status", op: "eq", value: "open" } },
      ids: ["3", "1"],
    },
    sort: { by: { field: "amount", direction: "asc" }, ids: ["2", "3", "1"] },
    groups: [{ by: ["status"], ids: [["1", "3"], ["2"]] }],
    sum: "amount",
  },
});
```

The data may also have `multiSort`, `change` (for the `changeRow` option), `filter.exported`, texts that a CSV of the
rows that the filter finds has, and `filter.notExported`, texts of the other rows, which it must not have.
`createCursorAdapter` checks cursor pages; a cursor that comes a second time fails the check. A group that no filter can say is
checked as in [`groupContract`](#a-group-means-its-rows), which `adapterContract` runs for each of `groups`.

## What an adapter says and returns

`capabilities` is an `AdapterCapabilities`. Its parts:

| Field           | Type                      | What it says                                                  |
| --------------- | ------------------------- | ------------------------------------------------------------- |
| `pagination`    | `PaginationMode`          | `"offset"` or `"cursor"`.                                     |
| `filtering`     | `FilteringCapabilities`   | `enabled`, and the `operators`.                               |
| `sorting`       | `SortingCapabilities`     | `enabled`, `multi`, optionally `nulls`.                       |
| `grouping`      | `GroupingCapabilities`    | `enabled`, optionally `maxDepth`.                             |
| `aggregations`  | `AggregationCapabilities` | `enabled`, the `functions` (`AggregationFunction`), and more. |
| `totalCount`    | `TotalCountPrecision`     | `"exact"`, `"approximate"` or `"none"`.                       |
| `exportFormats` | `ExportFormat` list       | What `exportRows` can make.                                   |

`allOperators` of `@bmesh/core` is the list of all filter operators, and `validOperatorsByColumnType` says which
a column type takes (`isOperatorValidForColumnType(type, operator)`). `defaultInMemoryCapabilities(pagination)`
is what `InMemoryAdapter` declares when you give none.

`getRows` resolves to a `GetRowsResult`: an `AdapterResult` of a `GetRowsResponse`. That is a `FlatGetRowsResponse` or a
`GroupedGetRowsResponse`; both have the fields of `GetRowsResponseBase`: `totalCount`, `groupCount`,
`nextCursor`, `prevCursor`, `pinnedTop`, `pinnedBottom` and `aggregates`. Aggregates of a group are an
`AggregationResult`, keyed by the `as` of each clause; a plain value is an `AggregationValue`. The `range` of a
query is a `Range`: an `OffsetRange` (`offset`, `limit`) or a `CursorRange` (`cursor`, `direction`, `limit`).
One condition of a filter is a `Predicate`: `field`, `op`, `value`.

An error is made with `gridError(kind, message, cause)`. The `GridErrorKind` is `network`, `adapter`,
`validation`, `aborted`, `unknown`, `lifecycle`, `timeout`, `auth`, `forbidden` or `not-found`.

```ts
import { err, gridError } from "@bmesh/core";

const refused = err(gridError("forbidden", "You may not read these rows."));
```

Each row needs an id of its own: a text that is not empty, and once in the list. For ids that are numbers, give the text:
`getRowId: (row) => String(row.id)`. `setData(rows)` of `InMemoryAdapter`
refuses other rows with a throw (an `Error` with the `kind` and `message` of a `GridError`) before anything changes, so
the rows of before stay. An adapter that is made with such rows does not throw, because that often happens while a page
renders: the grid shows the error until `setData` brings good rows. `useLocalRows` never throws for rows. What the grid says about the answers of a server is in
[Answers that are none](../refresh-and-errors/#answers-that-are-none).

`InMemoryAdapter` takes `InMemoryAdapterOptions`: `rows`, `columns`, `getRowId`, and optionally
`capabilities`, `pagination`, `nullSortPolicy`, `pinnedTop`, `pinnedBottom`, `groupChildren` and
`computedColumns`.

## An adapter of your own, in more detail

An adapter that holds some rows itself can use the logic of the in-memory one:

```ts
import { aggregateRows, defaultInMemoryCapabilities, evaluateFilter, groupRows } from "@bmesh/core";

const context = { columns, capabilities: defaultInMemoryCapabilities(), getRowId };
declare const all: Row[];

const matching = all.filter((row) => evaluateFilter(filter, row, context));
const groups = groupRows(matching, [{ field: "status" }], [], columns);
const totals = aggregateRows(
  matching,
  [{ field: "amount", function: "sum", as: "total" }],
  columns,
);
```

A `group` of `getGroupChildren` names its place with `path`, a list of `GroupScopePart` (`field`, `key`).
A server that answers only `getRows` can be asked the same: `buildGroupScopeFilter(filter, path)` adds the path
to a filter, and `remainingGroupClauses(groupBy, level)` gives the grouping that is left below the level of the
group.
`GroupChildren` are the rows or groups under a group. In `exportRows`, `isSelectionRequest(request)` and
`isAllFilteredRequest(request)` say which `scope` the request has; a selection is an `ExportSelectionPayload`,
either the `rowIds`, or "all that match" without the `excludedRowIds`.

`@bmesh/adapter-kit` has the steps that the shipped adapters share:

| Function                                     | What it does                                                                                                                |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `resolveOffsetWindow(range)`                 | `{ skip, take }` of an `OffsetRange`.                                                                                       |
| `resolveCursorWindow(range, decode)`         | `skip`, `take` and `basis` of a `CursorRange`; a `prev` page goes back by the limit, not below 0.                           |
| `encodeOffsetCursor`, `decodeOffsetCursor`   | A cursor that holds an offset.                                                                                              |
| `buildGroupRows(nodes, keys)`                | The groups of a response from a plain tree of `GroupNode` (`field`, `key`, `rowCount`, `aggregations`, `children`, `rows`). |
| `rekeyAggregations(raw, clauses)`            | The sums of a server under the `as` names (`AggregationKeyClause`); a missing one is `null`.                                |
| `mapHttpError(response, body)`               | An `HttpErrorResponse` (`status`) as a `GridError`, see [HTTP transport](#http-transport).                                  |
| `mapRequestError(cause, { caller, signal })` | A request without an answer (`RequestErrorContext`): `aborted` when the caller ended it, `timeout` or `network`.            |
| `paramsOf(query)`                            | The `params` of a query, `undefined` for an empty object.                                                                   |
| `composeSignals(signals, timeoutMs)`         | One `AbortSignal` of several, with an optional timeout.                                                                     |
| `releaseSignal(signal)`                      | Stops the timer of that timeout: call it when the request is over, in a `finally`.                                          |

## Paging groups

A grouped grid loads every level in blocks: the groups in the window, then the children of the open
ones. An adapter answers those requests in one of two ways.

- **`getRows` only.** The grid sends the group's path as extra `eq` filters and the remaining levels
  as `groupBy` (empty for the rows of a group). Every adapter that declares `eq` works this way.
- **`getGroupChildren(req)`** (optional). It receives a `GroupChildrenRequest`: the grid's full
  `query`, the group's `path`, a `range` among its direct children, `signal` and `reason`. The range is of
  the pagination that you declare: with cursor pages it is a cursor, and an implementation that reads `range.offset`
  finds none. Type it `GroupChildrenRequest<Row, Range>` then, or leave the method out. Return a
  `grouped` response with `groupCount` above the last level, and a `flat` one with `totalCount` for
  rows. `InMemoryAdapter` implements it; the REST and DevExtreme adapters do
  not. A wrapper that only forwards `getRows` still works, through the filter form.

```ts
import type { GroupChildrenRequest } from "@bmesh/core";

const getGroupChildren = ({ query, path, range, signal }: GroupChildrenRequest<Row>) =>
  api.children({ groupBy: query.groupBy, path, skip: range.offset, take: range.limit, signal });
```

With cursor pages:

```ts
import { ok, type Adapter, type GroupChildrenRequest, type Range } from "@bmesh/core";

const getCursorChildren: Adapter<Row>["getGroupChildren"] = async ({
  range,
}: GroupChildrenRequest<Row, Range>) => {
  const cursor = range.kind === "cursor" ? range.cursor : undefined;
  // Ask your server for the rows after `cursor`, and answer with its cursor for the next page.
  return ok({ kind: "flat", rows: [], ...(cursor && { nextCursor: cursor }) });
};
```

Return `rowCount` on every group (it sizes the scrollbar before the rows load) and `childCount` when
you know it. A group with `rowCount: 0` is not shown but keeps its server position. Children sent
inline as `GroupRow.children` are used without a request. `InMemoryAdapter` does that with
`groupChildren: "inline"`; by default it pages.

### A group means its rows

The `path` of a group has a key for each level, and an `eq` with these keys has to find exactly the rows of the
group: the grid opens a group with it, and a ticked group is sent as it. The keys of a server go back exactly as
they came. `GroupRow.key` is what the user sees, and may be another text.

`InMemoryAdapter` groups by the value that its filter compares: `filterValue` when the column has one, `1.0` and
`1.00` of an amount as one group, and a date by the day and the hour that the cell shows. The label is the value of
the first row in the group, and the groups stand in the order of their labels.

An adapter that wraps another one forwards `normaliseGroupKey` too. Without it the grid cannot tell that a row with
`1.00` is in the group with the key `1`: a row that was ticked before keeps its own tick when that group is ticked and
unticked, and the count says "about" meanwhile. An adapter whose key reads more than the field of the group sends, when
only such a field changed, a `cell-update` of the group's field as the last patch.

Not every group can be said that way: the key is an object, a symbol or `undefined`, `eq` is not an operator of the column or of the adapter
(`capabilities.filtering`), or you declare `grouping: { enabled: true, pathIsFilter: false }`. Then nothing is sent:

- the group cannot be ticked. `toggleGroupSelection` and `setSelection` return an error, a saved selection of it is
  left out and `events.selectionNarrowed` says so, and `canSelectGroups(api, path)` tells before;
- it opens only when you bring its rows yourself, inline or by `getGroupChildren`. Else `toggleGroup` returns an
  error, and the row has the reason in `whyClosed`.

`groupContract` of `@bmesh/core/testing` checks this with your own rows, in a test file:

```ts
import { groupContract } from "@bmesh/core/testing";

groupContract("orders by status", {
  createAdapter: () => nextAdapter, // your adapter, over these rows
  getRowId,
  groupBy: ["status"],
  // The ids in each group. Take values that look alike: 1.0 and 1.00, "A" and "a", null and "".
  expected: [["1", "2"], ["3"]],
});
```

## Simulating server latency

`createLatencyAdapter(inner, { seed, baseMs, jitterMs })` from `@bmesh/adapter-kit` wraps any
`Adapter` and delays each `getRows`, `getGroupChildren` and `exportRows` call by a seeded `baseMs ± jitterMs`. An
`AbortSignal` that fires before or during the delay resolves with an `aborted` error and the wrapped
adapter is never called. The result is a `LatencyAdapter` (configured with `LatencyAdapterOptions`)
that also reports `calls`, `aborted` and `delays`. It exists for perf fixtures and reproducible
latency tests, not for production use.

```ts
import { createLatencyAdapter } from "@bmesh/adapter-kit";

const adapter = createLatencyAdapter(inner, { seed: 20261221, baseMs: 120, jitterMs: 40 });
```

## HTTP transport

`GridTransport` is the HTTP execution seam: headers, timeout, retry, error normalisation and
telemetry live there, and `send` never throws (it resolves to a `GridTransportResponse`, either
`{ ok: true, status, data }` or `{ ok: false, error }`). A `GridTransportRequest` carries `url`,
`method`, `body`, `headers`, the `signal` and `timeoutMs`; a timeout is a `timeout` error, never
`aborted`. Retries happen only in the transport.

The REST and DevExtreme adapters do not use it: they call `fetch` themselves, and never repeat a request.

`createFetchTransport(options)` builds one from a caller-supplied `execute`. Its
`CreateFetchTransportOptions` are `execute`, `defaultTimeoutMs`, `retry`, `normalizeError` and
`onFailure`. A custom `normalizeError` receives a `FetchTransportNormalizeContext`
(`callerAborted`, `timedOut`). `mapServerHttpError(status, body)` is the default mapping.

One mapping from an HTTP status to a `GridError` is used by the transport, `mapHttpError` and both HTTP adapters:

| Status        | `kind`       | What it means                                 |
| ------------- | ------------ | --------------------------------------------- |
| 401           | `auth`       | The session ended.                            |
| 403           | `forbidden`  | A right is missing.                           |
| 404           | `not-found`  | There is no such thing.                       |
| 400, 422      | `validation` | The server refused a value.                   |
| 408, 429, 5xx | `network`    | A fault that may pass: `retryable` is `true`. |
| other 4xx     | `adapter`    | The request is wrong.                         |
| 200, no JSON  | `adapter`    | Another page answered, such as a login.       |

The error has the `status`. With a body `{ error: { code, message } }` it has that `code`, and its `message` is what
the user reads. A `validation` error without a `status` is of the adapter: it could not send the query.

`execute` throws for a status that is not a success, with the `status`, the parsed `body` and the `headers` on what it
throws. From the headers the transport reads `Retry-After`, in seconds or as a date, and waits at least that long
before it repeats the request. Above `retry.maxRetryAfterMs` (default 60,000) it does not repeat it, and the message of
the error says how long the server asks to wait. The error has it as `retryAfterMs`.

```ts
import { createFetchTransport, mapServerHttpError } from "@bmesh/adapter-kit";

const transport = createFetchTransport({
  defaultTimeoutMs: 15_000,
  retry: { maxRetries: 2, baseDelayMs: 200 },
  execute: async (req, signal) => {
    const res = await fetch(req.url, {
      method: req.method,
      headers: { "content-type": "application/json", ...req.headers },
      ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
      signal,
    });
    if (!res.ok) {
      // `fetch` does not throw for a status: without this a 403 would count as an answer.
      const body: unknown = await res.json().catch(() => undefined);
      const { status, headers } = res;
      throw Object.assign(new Error(`HTTP ${status}`), { status, headers, body });
    }
    return { status: res.status, data: await res.json() };
  },
});

const response = await transport.send({ url: "/api/rows", method: "POST", body: {}, signal });
if (!response.ok) console.error(response.error.kind);
mapServerHttpError(403, { error: { code: "Denied", message: "No access" } }); // kind "forbidden"
```

## Data-version pinning

Every request of one read is sent at the data version of the read's first response, so scrolling
and group expansion see one consistent version. `createVersionPinnedAdapter(config)` takes a
`VersionPinnedAdapterConfig` whose `getRows` is a `VersionedGetRows`: it receives the pinned
`version` (or `undefined`) and returns a result with `{ response, version }`. A `getGroupChildren` of the config is
read the same way. The other members of `Adapter` are passed on as with `createCallbackAdapter`; they are not pinned,
so one that reads the source takes `getPinState().version`. While the read is `stale`, `getRowIds`, `countSelection`,
`summariseSelection`, `matches` and `getChildren` are refused with the stale error, as `getRows` is. `exportRows` still
runs: an export is a new read of the data of now. When the source refuses the pinned
version, return an error whose cause is a `StaleVersionCause`; `isStaleVersionError(error)`
recognises it. The resulting `VersionPinnedAdapter` adds `getPinState()` (a `VersionPinState`:
`version`, `stale`), `subscribePin`, `reset()` and `bindGrid(grid)`, where the grid is any
`PinnableGrid` (a `GridApi` qualifies). A new filter, sort or group clears the pin.

```ts
import { createVersionPinnedAdapter, isStaleVersionError } from "@bmesh/adapter-kit";

const adapter = createVersionPinnedAdapter<Order, string>({
  columns,
  capabilities,
  getRows: async (query, { signal, version }) => fetchPage(query, { signal, etag: version }),
});
const unbind = adapter.bindGrid(api);
```

In React, `useVersionPinning(api, adapter)` binds the adapter and returns a `VersionPinning`
(`version`, `stale`, `reload()`). The adapter satisfies the structural `VersionPinSource`, so
`@bmesh/react` does not depend on the adapter kit. Show a "data moved on" banner when `stale`.

```tsx
const { stale, reload } = useVersionPinning(api, adapter);
return stale ? <button onClick={reload}>Data changed. Reload</button> : null;
```

## DevExtreme loadOptions filters

`@bmesh/adapter-devextreme-datasource-loader` lowers a core filter to the DevExtreme loadOptions
array DSL. `translateFilter(filter, dialect)` throws a `FilterTranslationError` for anything the
`LoadFilterDialect` cannot express. `defaultLoadFilterDialect` is the stock DevExtreme.AspNet.Data
dialect. The adapter takes another one as `filterDialect`, and offers the operators that it lists. A custom dialect
lists the accepted `operators` and may add `lowerNode`, which receives a
`LoadFilterLoweringContext` (`fallback()` gives the default translation). `joinLoadFilters` joins
operands with a combinator, `compactLoadFilter(filter, { maxDepth })` (`CompactLoadFilterOptions`)
flattens redundant nesting and `loadFilterDepth(filter)` measures it.

```ts
import {
  compactLoadFilter,
  defaultLoadFilterDialect,
  joinLoadFilters,
  loadFilterDepth,
  translateFilter,
} from "@bmesh/adapter-devextreme-datasource-loader";

const raw = translateFilter(filter, { ...defaultLoadFilterDialect, unaryNot: false });
const compact = compactLoadFilter(raw, { maxDepth: 4 });
loadFilterDepth(compact); // 3
joinLoadFilters(
  [
    ["a", "=", 1],
    ["b", ">", 2],
  ],
  "and",
); // [["a","=",1],"and",["b",">",2]]
```

Dialect lowering is three-valued: a dialect node hook may return a wire filter, `true` (no restriction)
or `false` (matches nothing). The result type is `LoweredLoadFilter`. `combineLoweredFilters(op, parts)`
folds `and`/`or` over that lattice (any `false` in an `and` is `false`, any `true` in an `or` is `true`), and
`materializeLoweredFilter(lowered, dialect)` turns the top-level value into a wire filter: `true` becomes no
filter, and `false` becomes the dialect's `neverMatches` predicate, or a fail-closed `unsatisfiable` error when the
dialect has none. This keeps a `not` over an always-true clause from widening the result (INV-5).
