---
title: View state
summary: Save, restore and diff the user's view of a grid (ADR-0023).
group: features
order: 15
---

A _view_ is what a user saves and shares: column order, widths, hidden and pinned columns, sort,
groupBy and column filters. It excludes selection, expansion, scroll, focus and the app-scoped
programmatic filter. See ADR-0023.

The grid reads and applies views; storing, naming and sharing them is up to the app.

## Turning it on

Views are opt-in: a grid that does not use them does not bundle them.

```tsx
import { viewState } from "@bmesh/core";

const api = useGridApi({ adapter, getRowId, viewState: viewState({ initial: saved }) });
```

`createGrid` takes the same option. `ViewStateOptions.initial` is the view to open with, as a
`ViewState` or as `encodeViewState` wrote it; it is in the first request. `null` and `undefined` mean
that there is none. A view that is rejected, or that names columns the grid does not have, is reported
on the console, in production too. `initial` is read once per `gridKey`: give a view that loads later to
`applyViewState`.

Without the option (its type is `ViewStateModel`) `getViewState`, `getDefaultViewState`,
`subscribeViewState` and `useViewState` throw a `GridConfigError`, and `applyViewState` and
`resetViewState` return an error. An empty view would be worse: the app could save it over a real one.

## ViewState

`ViewState` is `{ version: 1, columns, sort, groupBy, filters }` plus the optional facets
`columns.labels`, `computedColumns`, `expansionDefaults`, `filterSlots` and `density`. A column
width is a `ColumnWidth` (a number or `"auto"`; `"auto"` equals only `"auto"`) and a `groupBy` entry
may carry a `direction` (missing means `"asc"`). `density` is a `ViewDensity` (`rowHeight`, optional
`headerHeight` and `groupRowHeight`) and each `filterSlots` entry is a `SerializedFilterExpr`. Its facets are named by `ViewFacet`, and
`VIEW_FACETS` lists all twelve: `order`, `widths`, `hidden`, `pinned`, `labels`,
`computedColumns`, `sort`, `groupBy`, `expansionDefaults`, `filters`, `filterSlots`, `density`.

```ts
const view: ViewState = api.getViewState();
const defaults = api.getDefaultViewState();
```

## Codec and diff

`encodeViewState` produces canonical versioned JSON. `decodeViewState` never throws: it returns an
`AdapterResult` with the state and the `droppedKeys` it ignored. `diffViewState(a, b)` returns the
facets that differ.

```ts
import { decodeViewState, diffViewState, encodeViewState } from "@bmesh/core";

const json = encodeViewState(api.getViewState());
const decoded = decodeViewState(json);
if (decoded.ok) {
  const changed = diffViewState(api.getViewState(), decoded.value.state); // e.g. ["sort"]
}
```

## View token and page string

`encodeViewToken(state)` writes one grid's view as a compact, human-readable, versioned string and
returns `{ token, omitted }`. `decodeViewToken(token, { knownColumns, lockVisible, minWidth })`
reads it back as an `AdapterResult<{ state, dropped }>`; its second argument is a `ViewTokenContext`. It never throws: a token over
`VIEW_TOKEN_MAX_LENGTH` (64 KiB), without the `t1` version, or with a malformed percent-escape is an
`err`. Unknown columns are dropped and listed in `dropped` (one `DroppedRef` each, so
`dropped.length` is the count), a `lockVisible` column is never hidden, a width below `minWidth`
is ignored (both are reported in `dropped`), and columns the token omits are appended in schema
order.

```ts
import { decodeViewToken, encodeViewToken } from "@bmesh/core";

const { token, omitted } = encodeViewToken(api.getViewState());
// t1;s=amount.d;f=status:open|pending;h=notes;p=id.s;g=status.a;x=ce;o=id,amount,status,notes;w=id.80,notes.auto;d=32
const shareable = !omitted.includes("filterSlots") && !omitted.includes("computedColumns");

const decoded = decodeViewToken(token, {
  knownColumns: schemaColumnIds,
  lockVisible: new Set(["id"]),
  minWidth: 60,
});
if (decoded.ok) api.applyViewState(decoded.value.state);
```

The grammar is `;`-joined segments after `t1`, each omitted when empty except `o=`: `s=` sort
(`id.a` or `id.d`), `f=` column filters (`id~text` contains, `id:v1|v2` set, `id>min<max` range,
`id@from_to` dates; one bound may be empty), `h=` hidden, `p=` pinned (`id.s` or `id.e`), `g=`
groupBy (`id.a` or `id.d`), `x=` expansion defaults (`c` or `e` per level), `o=` order, `w=` widths
(`id.80` or `id.auto`) and `d=` row height. Ids matching `[A-Za-z0-9_-]+` are written as they are;
every other id is percent-encoded, `.` included, so `extraProperties.Currency` becomes
`extraProperties%2ECurrency`. Values use `encodeURIComponent` plus `%21` for `!`, so a token never
contains the page separator `!`. Range and date bounds decode as strings; a one-sided range decodes
to `gte` or `lte`.

`omitted` lists the facets the token cannot carry: `labels`, `computedColumns` and `filterSlots`
when non-empty, `density` when it has more than `rowHeight`, and `filters` when a column filter has
no token form. A page must not offer the token as a share string while `omitted` contains
`filterSlots` or `computedColumns`.

`composeViewString({ version: "v1", shell, tokens })` builds the page string
`v1!layout!linked!look!token[!token]` from app-owned shell fields and one token per grid.
`parseViewString(s, expectedShellFields)` splits it again (an `err` for a wrong version, too few
fields, a bad escape or a string over `VIEW_STRING_MAX_LENGTH`) and never splits inside a token. Shell fields are percent-encoded, so plain
ones are unchanged.

```ts
const page = composeViewString({
  version: "v1",
  shell: ["split", "1", "compact.0.horizontal"],
  tokens: [tokenA, tokenB],
});
const parsed = parseViewString(page, 3); // ok: { shell: [...], tokens: [tokenA, tokenB] }
```

## Applying a view

`api.applyViewState(state, options)` applies the changed facets as a single update, so a sort,
filter and groupBy change causes at most one fetch. `ApplyViewStateOptions.onUnknownRef` is
`"report"` (default: drop unknown columns and return them) or `"error"` (reject the whole apply).
Each `DroppedRef` names the `facet`, the `ref` and whether dropping it `widensResult`.
`resetViewState()` applies the default.

```ts
const result = api.applyViewState(saved, { onUnknownRef: "report" });
if (result.ok) {
  for (const d of result.value.dropped) console.warn(d.facet, d.ref, d.widensResult);
}
```

## Change stream

`subscribeViewState` takes a `ViewStateListener` called with the new state and a `ViewStateChange`
(`facets` and `origin`, `"api"` or `"user"`). It fires once per effective view change, never on
scroll, selection or data.

```ts
const off = api.subscribeViewState((state, change) => {
  if (change.origin === "user") save(encodeViewState(state));
});
```

## React

`useViewState(api)` returns a `UseViewStateResult`: `viewState`, `defaultViewState`, `isDirty`,
`apply` and `reset`. It re-renders only when a view facet changes.

```tsx
const { viewState, isDirty, apply, reset } = useViewState(api);
return (
  <button disabled={!isDirty} onClick={() => reset()}>
    Reset view
  </button>
);
```
