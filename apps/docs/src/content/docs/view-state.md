---
title: View state
summary: Save, restore and diff the user's view of a grid (ADR-0023).
group: features
order: 15
---

A _view_ is what a user saves and shares: column order, widths, hidden and pinned columns, sort,
groupBy with its default expansion, column filters, the filter slots `user` and `quick:*`, computed
columns and density. See ADR-0023.

Not part of a view: selection, focus, scroll, the groups a user opened or closed, the search, `params`,
the programmatic filter, the `scope` slot, slots set with `{ persist: false }` (`FilterSlotOptions`), and
system columns (`system: true`, and view-only action columns). Applying a view leaves all of these as
they are; a system column keeps its place, width and pin.

The grid reads and applies views; storing, naming and sharing them is up to the app.

## Turning it on

Views are opt-in: a grid that does not use them does not bundle them.

```tsx
import { viewState } from "@bmesh/core";

const api = useGridApi({ adapter, getRowId, viewState: viewState({ initial: saved }) });
```

`createGrid` takes the same option. `ViewStateOptions.initial` is the view to open with, as a
`ViewState`, as `encodeViewState` wrote it, or as a function that reads it (called once for each grid);
it is in the first request. `null` and `undefined` mean
that there is none. A view that is rejected, or that names columns the grid does not have, is reported
on the console, in production too. `initial` is read once per `gridKey`: give a view that loads later to
`applyViewState`.

A page can have a default view of its own, `defaults` (`ViewDefaults`: `sort`, `groupBy` and `filters`):

```ts
viewState({ initial: saved, defaults: { sort: [{ columnId: "date", direction: "desc" }] } });
```

The grid opens with it when there is no `initial`, `resetViewState()` goes back to it, and `isDirty` of
`useViewState` compares with it. The columns of the default view are as their definitions say: `hidden`,
`width`, `pinned` and the order. Use it instead of a sort in `initialState`, not with one.

Without the option (its type is `ViewStateModel`) `getViewState` and `getDefaultViewState` give
`undefined`, `useViewState` gives `undefined` for `viewState` and `defaultViewState`, and
`applyViewState` and `resetViewState` return an error. Not an empty view: the app could save it over a
real one. The readers are typed `ViewState | undefined`, so a grid with the option writes
`api.getViewState()!`.

## ViewState

A column that a view does not name, in `order` or `hidden`, is as its definition says: at the end, and hidden
with `ColumnDef.hidden`. `getDefaultViewState()` hides those too.

A facet that is still as the grid was created is left out, and `applyViewState` gives a facet that a view
leaves out its default back.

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
`AdapterResult` with the state, the `droppedKeys` it ignored, and in `dropped` everything it left out. `diffViewState(a, b)` returns the
facets that differ. Ticked values and the parts of an `and` or `or` have no order, and filter values
compare as text, so a view equals its JSON. `encodeViewState` keeps the type of a `Date` or a bigint in a
filter; plain `JSON.stringify` makes text of it.

An older version is migrated, a newer one is an error, and so is anything that is no view. Version 0 is
the view part of a saved `GridState` (`{ columns, sort, groupBy, columnFilters }`): to turn one into a
view, apply it with `version: 0`.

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
order. Name the columns that are defined as `hidden` in the optional `hidden` of the context: a token that
does not know one then leaves it hidden.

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

`api.applyViewState(state, options)` is one step: at most one request, one publication and one
`viewApplied` event. A view that equals the one on screen asks for nothing. A search or filter that still
waits for its debounce goes in the same request. A view that is refused changes nothing.

It returns an `AppliedView`:

- `applied`: the view as the grid has it now, with new columns appended in schema order.
- `dropped`: what this grid cannot have, one `DroppedRef` each: a column that is gone, a filter that its
  column cannot do or whose value does not fit it (`"1,000"` on a number column, no value at all, more
  than 10,000 values), a slot whose filter does not fit, a level the adapter cannot group by, a
  `lockVisible` column that the view hides, a size outside 8 to 1,000 px (heights) or 10,000 px (widths),
  and keys that no view has (`facet: "unknown"`, for example the selection of a saved `GridState`). **With `widensResult: true` a filter was dropped: tell the
  user that they see more rows than the view promised.**
- `ignored`: facets that an option of the grid decides: `density` while the `density` option is set, and
  `labels`, which belong to the `columns` option.

`ApplyViewStateOptions.onUnknownRef` is `"report"` (the default) or `"error"`: refuse the view instead of
dropping anything. `resetViewState()` applies the default.

```ts
const result = api.applyViewState(saved);
if (!result.ok) toast(result.error.message);
else if (result.value.dropped.some((d) => d.widensResult))
  toast("You see more rows than this view had.");

const off = api.events.viewApplied.subscribe(({ applied, dropped, ignored }) => {});
```

`events.viewApplied` fires only with the `viewState` option.

### Is the view changed?

Compare with what `applyViewState` returned as `applied`, not with the view you saved. The saved one may
lack a column that is new since, and would look changed at once.

```ts
const baseline = result.value.applied; // may be stored as JSON
const isDirty = diffViewState(baseline, api.getViewState()).length > 0;
```

### Together with other options

- **Selection**: a view that changes the query follows the selection policy, like any other new query.
- **Deferred live changes**: a view of the columns leaves them waiting; a new query reads them.
- **Linked tables**: the linked grids get the columns of a view as one change with origin `link`.
- **Cell editing**: nothing is sent. An open editor stays open, or becomes a draft when the view hides its
  column.

## Automatic widths

A column width can be `"auto"`: in a view, or with `api.setColumnWidth(id, "auto")`. The grid measures the
header and the first rows once and keeps that width until another adapter comes. The view goes on saying
`"auto"` until the user resizes the column.

```ts
viewState({ autoWidth: { min: 100, max: 600 } }); // AutoWidthOptions; default 40 and 1000
```

The text is measured, in `13px system-ui`. Give `measure` for another font, and a width in px to a column
that draws more than its text. Without the `viewState` option `"auto"` is the default width.

## Change stream

`subscribeViewState` takes a `ViewStateListener` called with the new state and a `ViewStateChange`
(`facets` and `origin`: `"api"` for `applyViewState`, `"link"` for the copy of a linked grid's change,
`"columns"` when the grid got other columns and nobody changed the view, otherwise `"user"`). It fires once per effective view change, never on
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

## Remembering the view on screen

`createLocalStorageViewStorage(key)` makes a `ViewStorage` and `usePersistedViewState(storage, value)`
saves to it. A page that does not import them does not bundle them.

```tsx
const storage = createLocalStorageViewStorage("items-v1"); // outside the component

const api = useGridApi({ adapter, getRowId, viewState: viewState({ initial: storage.load }) });
usePersistedViewState(storage, useViewState(api).viewState);
```

- Pass the function `storage.load`, not its result: it is read once for each grid, before the first
  request. Neither the default view nor its request comes first.
- The value is written 300 ms after the last change (`PersistedViewStateOptions.debounceMs`), and at once
  when the page closes or the component goes. The value of the first render is not written.
- A view that changed without the user is not written: one that lost a part when it was applied, or that
  got the columns of a later adapter. What is stored stays whole until the user changes something. Code
  that stores views in another way asks `viewToStore(view)` for the one to store.
- **Two tabs**: a tab that only looks writes nothing. Of two that change the view, the last one wins; a
  tab does not follow the other.
- **A storage that is full, forbidden or holds garbage** never throws: the grid opens with the default
  view, and `console.warn` says so once (`LocalStorageViewStorageOptions.onError` takes that over).
- **Server rendering**: the server has no `localStorage`, so its HTML shows the default view, and with a
  stored view React makes the grid again in the browser. To avoid that, render the grid only in the
  browser, or write a `ViewStorage` (`load` and `save`) over something that the server can read, such as
  a cookie.

To keep more than the view, for example the layout of the page, pass a `ViewCodec` (`encode` and
`decode`) as the second argument, and your own object as the value.

The example `saved-views` has named views, the marker and a reload.
