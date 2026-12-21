---
title: View state
summary: Save, restore and diff the user's view of a grid (ADR-0023).
group: features
order: 15
---

A _view_ is what a user saves and shares: column order, widths, hidden and pinned columns, sort,
groupBy and column filters. It excludes selection, expansion, scroll, focus and the app-scoped
programmatic filter. See ADR-0023.

## ViewState

`ViewState` is `{ version: 1, columns, sort, groupBy, filters }`. Its facets are named by
`ViewFacet`, and `VIEW_FACETS` lists them: `order`, `widths`, `hidden`, `pinned`, `sort`,
`groupBy`, `filters`.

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
