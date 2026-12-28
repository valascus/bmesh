# View state: what a user saves of a grid

Status: Accepted (2026-12-23). Amends the state part of ADR-0011. Source: the master plan D-15, §7.13, §8.14, INV-5, INV-11, streams (a0) and (a), DV-08-1 to -4 and DV-08-40 to -54. That views are opt-in was decided by council budgets (round 5) and approved by the owner.

A _view_ is what a user saves, names and shares: how a grid is laid out, and which slice of the data it shows. `GridState` (ADR-0011) is the wrong unit for that. It also has the state of the session (selection, open groups) and the filter of the app, so a view made of it would bring back things that no view may own.

## Decision

### Who does what

- **The grid reads, applies and compares views. The app stores, names and shares them** (decision of the owner). bmesh has no list of views, no names, no "save as", no share dialog, and no dirty marker of its own.
- What an app needs for its half are small helpers that know the columns: a codec, a share token, and a seam for storage.

### Views are opt-in

- `viewState: viewState({ initial, autoWidth })`, for `createGrid` and `useGridApi`. A grid without it does not bundle the code.
- Without it `applyViewState` and `resetViewState` return a `validation` error. `getViewState` and `getDefaultViewState` give `undefined` and are typed so, `subscribeViewState` never calls, and the console says once which option is missing. Not an empty view: it could be saved over a real one. (Amended 2026-12-28; before, the readers threw a `GridConfigError`.)
- `initial` is a view, its JSON, or a function that reads it. Core applies it before `start()`, so it is in the first request; a view that is read later would cost a second one. It is read once for each grid (`gridKey`).
- An `initial` that is refused, or names columns that are gone, is reported with `console.error` in every build. Nobody can listen to the grid at that moment, and the user sees other rows than they saved.

### What is in a view

- `ViewState` is `{ version: 1, columns: { order, widths, hidden, pinned, labels? }, sort, groupBy, filters }`, and optionally `computedColumns`, `expansionDefaults`, `filterSlots` and `density`. `ViewFacet` names the twelve facets.
- **A facet that is left out is as the grid was created.** `getViewState` leaves it out then, and `applyViewState` gives it its default back, so a view does not depend on the one before it.
- **Not in a view**, and untouched when one is applied: the selection, the focus, the scroll position, the groups a user opened or closed, the open row, drafts, the search, `params`, the filter of the app, the `scope` slot, slots set with `persist: false`, and system columns. A new query has its usual effects: the selection follows its policy (ADR-0018), and another `groupBy` starts with its own expansion.
- `labels` is data of the app. The `columns` option is the only writer of a header, so the grid lists the facet in `ignored`.
- `"auto"` widths stay `"auto"` in the view. The option measures them once, from text on a canvas; core has no DOM.

### Applying one

- **One step.** Everything is checked first; then one `applyState` in one store batch writes it: at most one request, one publication, one `viewApplied` event. A view that is refused changes nothing. One that equals the view on screen asks for nothing and publishes nothing. Facets of the columns alone never fetch, except for a computed column that nothing used before.
- **The result says what became of it**: `{ applied, dropped, ignored }`. Everything that this grid cannot have is in `dropped`, down to keys that no view has. A filter that was dropped has `widensResult: true`, because the user sees more rows than the view promised (INV-5). `onUnknownRef: "error"` refuses the view instead.
- **The dirty marker** of the app compares with `applied`, not with what was saved: the saved view may lack a column that is new since. `diffViewState` compares filter values as text and ticked values without order, so a view equals its JSON.

### Hearing of a change

- `subscribeViewState` tells of each effective change once, with its facets and its origin: `user`, `api`, `link` (a linked grid, ADR-0020) or `columns` (another adapter, other overlays). It never tells of scrolling, selecting or data.
- `getViewState` returns the same object until a facet changes, so `useViewState` renders no more than that.

### Texts of a view

- **JSON.** `encodeViewState` writes the keys in one order. `decodeViewState` never throws, migrates step by step, and lists what it left out. Version 0 is the view part of a saved `GridState`. The version stays 1 as long as additions are optional.
- **Token.** `encodeViewToken` makes a short text that a person can read, for a link: `t1;s=amount.d;f=status:open|pending;…`. It cannot carry everything: `omitted` names the facets that it left out, and a page must not offer a link while `filterSlots` or `computedColumns` are among them. `decodeViewToken` never throws and takes at most 64 KiB.
- **Page string.** `composeViewString` and `parseViewString` put the fields of the app's shell and one token for each grid into one text.

### Storage

- `ViewStorage` is a seam of two methods, `load` and `save`; neither throws. `createLocalStorageViewStorage(key, codec?)` is one implementation, and an app can write another over its own server.
- `usePersistedViewState(storage, value)` only writes. Reading belongs to the grid, before its first request: `viewState({ initial: storage.load })`.
- **Only what the user made is written.** The first value is not, so a tab that only looks does not replace the view of another. Nor is a view that came about without the user: one that lost a part when it was applied, or that got the columns of a later adapter. `viewToStore` gives the one to store instead.
- These are imports of their own in `@bmesh/react`. An app that stores views elsewhere does not bundle them.

## Considered Options

- **Save `GridState`.** Rejected: it brings back the selection, the open groups and the filter of the app.
- **A catalogue of saved views in bmesh.** Rejected: names, rights and sharing are different in each product.
- **Apply a view with the setters of each facet.** Rejected: sort, groups and filters would each publish, and each could fetch.
- **Drop what is unknown without a word**, as `applyState` can. Rejected: a lost filter shows rows that should not be there.
- **Base64 of the JSON as the share text.** Rejected: neither short nor readable.
- **An empty view from a grid without the option.** Rejected: see above.
- **Read the storage in the React hook.** Rejected: the default view and its request would come first.

## Consequences

- A page has saved views, a dirty marker, a reset and share links with a few lines of its own, and one request for each view.
- An app must show what `dropped` says when `widensResult` is set. The grid cannot do that for it.
- `applied` has to be kept, next to the name of the view, as long as the marker is shown.
- A page that uses views pays for them (`saved-views` in `perf/consumer-bundle.ts`); a grid without them carries only the refusing methods.
- Open: a label has no writer in the grid (DV-08-42), `nulls` of a sort is not in a view, and a baseline that was stored before a column was added looks changed until the view is applied again.

## History

- 2026-12-21, performance thread: a first, strict subset (columns, sort, groups, column filters), in every grid, with `initialViewState`.
- 2026-12-22: opt-in; `initialViewState` became `viewState({ initial })`.
- 2026-12-23: all facets, one step, `applied` and `ignored`, the token, storage. Then the review: whatever a view loses is reported, a query is checked before anything is written, and only what the user made is stored.
- 2026-12-28: a feature that is off has one rule (ADR-0015): the readers give `undefined` and do not throw.
