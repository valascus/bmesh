# bmesh

An opinionated, framework-agnostic data-grid for large datasets, especially finance. Ships a headless TypeScript core plus a React shell, with separately-installable backend "adapters." The first version targets readiness for finance platforms, with architectural seams for larger financial-services workloads.

## Language

### Core abstractions

**Adapter**:
A class implementing the contract for fetching, sorting, filtering, grouping, mutating, exporting, and live-streaming rows from a specific backend. Declares its **Capabilities**.
_Avoid_: datasource, row source, backend, provider.

**InMemoryAdapter**:
Built-in **Adapter** that operates on a pre-fetched array, implementing the same contract as remote adapters (filter/sort/group/agg done locally). `useLocalRows` of `@bmesh/react` makes one for the rows of a component.

**Capability**:
A flag advertised by an **Adapter** declaring what it supports — filter operators, random access vs cursor pagination, `totalCount` precision, grouping, aggregations, pinned rows, export formats, select-all-across-pages. The grid degrades UX honestly based on capabilities; it never offers a control the adapter cannot honor.

**Query**:
The single shape of a read request sent from grid to **Adapter**. Composed of: a **Range** (offset/limit or cursor), an optional **Filter Expression**, ordered **Sort Clauses**, **Group Clauses**, and **Aggregations**.

**Range**:
The portion of the dataset being requested. Either `{offset, limit}` (random-access mode) or `{cursor, direction, limit}` (cursor mode). Mode is per-**Adapter**, declared in **Capabilities**.

### Filtering

**Filter Expression**:
A tree of `and` / `or` / `not` nodes terminating in **Predicates**. Composable, server-translatable.
_Avoid_: "filter" used loosely; clarify whether the speaker means the expression or a column filter chip.

**Predicate**:
A leaf in a **Filter Expression**: `{field, op, value}`.

**Operator**:
A specific filter operation (e.g. `eq`, `gt`, `between`, `contains`, `in`). Availability per column is the intersection of (operators valid for the column's type) and (operators in the **Adapter**'s **Capabilities**).

### Columns

**Column Definition**:
A type-discriminated schema entry: `type: "number" | "string" | "date" | "currency" | "boolean" | "enum" | "actions" | "custom"`. The type drives default rendering, filter operators, sort comparator, alignment, aggregation defaults. _Shape only_ — at runtime a Column Definition plays one of the roles below.

**Schema Column**:
A **Column Definition** declared by an **Adapter** via `adapter.columns`. Authoritative for query semantics: `field`, `type`, and the server-translatable operators it permits. Always queryable.
_Avoid_: "data column", "adapter column".

**Column Overlay**:
A view-only configuration applied to a **Schema Column** matched by `id`. Carries presentation (label, alignment, formatter, custom renderer, width, pinning) but never other schema facts: it may repeat those that are equal, as one list for the adapter and the grid does (`defineColumns`). Attempts to change `type`, `field`, or the queryable operator set fail at grid construction with a `validation` **GridError**.
_Avoid_: "column override" (implies it can change schema; it cannot).

**View-only Column**:
A **Column Definition** declared by the grid whose `id` does not match any **Schema Column**. Must be either `type: "actions"` or `type: "custom"` without a `field` — any other shape (including a `field` reference) is rejected at construction. Renders values but is never referenced in a **Query**. Saved **Grid State** that sorts, filters, groups, or aggregates by a View-only Column loses that clause, by name; a setter that names one fails validation and the previous query state is retained. Normalized columns expose derived copyability for downstream copy/export shells: field-backed Schema Columns are copyable, Schema Columns without a `field` are not copyable even when they have a `valueGetter`, View-only custom columns are copyable only when they have a `valueGetter`, and Actions Columns are not copyable.

**Column Group**:
A named set of columns with a header of its own above theirs (`columnGroups()`, ADR-0029). Presentation only: it is in no **Query**, **Grid State** or **View State**, and it holds no column in place. Its header spans each unbroken run of its visible columns.
_Avoid_: "group" alone, which is a **Group Row**; "parent column", "nested column".

**Actions Column**:
A built-in **View-only Column** of type `"actions"` containing a list of **Row Actions**. Renders as inline buttons or a kebab menu.

**Field**:
A top-level key into the row (`keyof TRow`). Server-translatable.
_Avoid_: "accessor" (a TanStack term that conflates field with computed value).

**ValueGetter**:
A function `(row) => unknown` for computed or nested column values. **ValueGetter** columns are client-only by default — the adapter doesn't see them in **Queries**. A ValueGetter beside a `field`, or on a **Column Overlay** of a column that the adapter reads itself, is never called; development warns.

**Dotted Path**:
A string like `"instrument.symbol"` usable as a **Field** when the **Adapter** understands it.

### Rows

**Row ID**:
A stable string identifier for a row, derived via the grid's `getRowId(row)` function. Required for selection, live **Patches**, and group expansion. Implicit indices are not row IDs.

**Group Row**:
A non-leaf **Synthetic Row** in a grouped query result, representing an aggregate over its descendants. Expandable; expansion uses **Inline Children** when the adapter supplied them in the response, otherwise triggers a child **Query** with an extended filter scoped to the group key.

**Inline Children**:
Optional pre-fetched subtree on a **Group Row**, supplied by the **Adapter** when it has the data cheaply available (typically **InMemoryAdapter** or small server responses). When present, the grid renders them on expand without a round-trip; when absent, expand issues a child **Query**.

**Detail Row**:
A variable-height **Synthetic Row** inserted below a data row to display detail content (audit history, match reasons, comments). Rendered by a user-supplied `detailRenderer`.

**Synthetic Row**:
Any row inserted by the grid that is not a record returned by an **Adapter** — currently **Group Rows**, **Detail Rows**, and **Pinned Summary Rows**.

**Render Row**:
The discriminated union used by renderers for body rows. Its top-level `kind` field is reserved by bmesh (`"data"`, `"group"`, and later `"detail"`); application row data may still contain its own `kind` property inside the nested `row` value.

**Pinned Summary Row**:
A row anchored to the top or bottom of the viewport, supplied by `adapter.getRows(...).pinnedTop` / `pinnedBottom` or by app-supplied static config. Kept for disclaimers and static rows; totals use the **Totals Row** instead. Does not participate in selection, sort, filter, group, or live **Patches**.
Pinned rows are not body render rows and are not addressable through body-row APIs or the generic `data-bmesh-row-id` selector; React panels expose `data-bmesh-pinned-row-id` for pinned-row-specific tests and styling.

### Live updates

**Patch**:
A live-update event emitted by `adapter.subscribe()`. Discriminated union: `cell-update | row-update | row-insert | row-delete | row-move`. Plus an `onInvalidate` channel as escape hatch.

**Backpressure Coalescing**:
The grid's behavior when **Patches** arrive faster than render budget: drop intermediate `cell-update` patches for the same `(rowId, field)`, never coalesce structural patches (insert/delete/move).

### Selection

**Selection**:
`{ base: "none"|"all", scope: QueryScope, groupBy, rules: Map<PathKey, GroupRule>, include: Map<id, PathKey|null>, exclude: Map<id, PathKey|null>, range? }`. Effective state: id exception → deepest rule → base. One `toFilter()` encodes it for the server (§7.1). "Explicit Selection" = `base: "none"` with no rules; "All-Matching Selection" = `base: "all"`.

**Range Selection**:
A contiguous rectangular set of cells. Excel-style. Used for copy-as-TSV.

**Focused Cell**:
The single cell that owns keyboard focus. Distinct from **Selection** — a cell can be focused without being selected.

### Actions

**Action**:
The data shape `{ id, label, icon?, onClick, visible?, disabled?, requiresConfirm? }` describing an executable operation on one row (**Row Action**) or a **Selection** (**Bulk Action**).

**Row Action**:
An **Action** applied to a single row, surfaced via the **Actions Column** or context menu.

**Bulk Action**:
An **Action** applied to the current **Selection**, surfaced via the `<GridToolbar>`. Handlers acting on a filter-described **Selection** (`base: "all"`) typically pass `toFilter()` to a server bulk endpoint rather than iterating rowIds.

### Rendering & styling

**Pinned Column**:
A column rendered in a sticky scroll container anchored to inline-start or inline-end. RTL-aware via CSS logical properties.

**Tone**:
A semantic visual category — `danger | success | warning | info | neutral` — used by **Finance Cell Renderers** and theme tokens. Decouples meaning from specific colors so different **Themes** can paint tones differently.

**Finance Cell Renderer**:
A built-in cell renderer shipped in `@bmesh/finance` for common finance patterns — **Status Badge**, **Confidence Cell**, **Delta Cell**. Each maps configuration to a **Tone** and a layout.

### Multi-grid

A workspace is N independent grids plus an app-owned shell; there is no 2-tuple coordinator.

**Linked Tables**:
An opt-in link between N grids that syncs column order/hidden/pinned/width for shared column ids and horizontal scroll position. Sort, filters, search, groupBy, selection, expansion and vertical scroll are never linked. Implemented as composable behaviours in `@bmesh/multi-grid` (§7.12).

**Match**:
Deferred. A recorded link between rows in two **Grids** within a finance view: `{ id, leftIds: string[], rightIds: string[], confidence?, status, reason? }` (1:1, 1:N, N:1, N:M). The mutable `Match`/`MatchIndex` return only with `linkHighlight`, a later helper; until then the app owns match data.

### State

**Grid State**:
A versioned JSON snapshot of all user-facing grid configuration — columns (order, widths, visibility, pinning), sort, filter, groupBy, expandedGroups, expandedDetail, selection. Serializable for saved views and URL sync. Excludes transient state (focus, scroll, loading). Remains the internal superset of **View State**, which narrows it for persistence.

**View State**:
The serialisable, user-facing view: column order/widths/hidden/pinned/labels, computed columns, sort, groupBy, per-level expansion defaults, column filters, persisted filter slots (`user`, `quick:*`), density. Excludes the `scope` slot, selection, focus, scroll, expansion exceptions, search, open row, drafts. **Grid State** remains the internal superset.

**View Token**:
Compact, human-readable, versioned per-grid string encoding of a View State (§7.13). The app composes page-level strings from per-grid tokens.

**Theme**:
A CSS file that styles the structural class names by setting `--bmesh-*` design tokens. Lives in `@bmesh/themes`. Multiple themes can coexist; user themes override token values.

### Phases 10–22 vocabulary

Terms introduced by the Phases 10–22 design (`docs/plans/2026-06-02-phases-10-22-design.md`; ADR-0011..0014).

**Adapter Kit**:
Optional `@bmesh/adapter-kit` — base helpers (capability defaulting, `AbortSignal` wiring, HTTP-error→`GridError`, group-tree→**Group Row** reconstruction, aggregation re-keying, pagination) plus `createCallbackAdapter`. The shipped adapters build on it; the contract test suite is re-exported from `@bmesh/adapter-kit/testing`.

**Callback Adapter**:
An **Adapter** produced by supplying a function per operation via `createCallbackAdapter`. The backend-agnostic escape hatch.

**DataSourceLoader Adapter**:
`@bmesh/adapter-devextreme-datasource-loader` — speaks the `DevExtreme.AspNet.Data` `DataSourceLoader` `loadOptions`-over-HTTP protocol through a structural `DataSourceLoaderStore` seam. The OData wire flavor (`@bmesh/adapter-devextreme-odata`) is deferred to a later version.

**Export Request**:
A viewport-independent export descriptor: **Query** fields minus `range`, plus `scope`, optional `selection` payload, `format`, `includePinned?`. For an all-matching selection the payload carries only `excludedRowIds`; the matched set is `request.filter`, which adapters treat as authoritative.

**Group Count**:
`GetRowsResponse.groupCount` — count of top-level groups, distinct from `totalCount` (logical leaf rows). Drives grouped pagination and scroll extent; both counts are scoped to the parent in a child query.

**Positioner Host / Semantic Box**:
Virtualization geometry lives on private bmesh-owned **positioner hosts** (`.bmesh-row-positioner`, `.bmesh-pinned-row-positioner`, and the main-cell `.bmesh-cell-positioner`); the public **semantic boxes** (`.bmesh-row`, `.bmesh-pinned-row`, `.bmesh-cell`) receive consumer `rowStyle`/`cellStyle`, classes, and highlights. Pinned-column cells are direct semantic cells (no positioner). Virtualization safety holds by construction — no style denylist.

**Class/Attribute/Style Composer**:
The single imperative writer (ADR-0014) that, on the subscription tick, writes built-in → conditional → highlight classes and consumer styles to the **semantic box** (never the host), sets the flash `data-bmesh-cell-flash` attribute, and clears stale style keys on recycle.

**Tone Class**:
`bmesh-cell-tone-*` / `bmesh-row-tone-*` — the stable, additive class-name contract paired with ADR-0010 **Tone** tokens. Structural (no color) in `@bmesh/react`; colored in `@bmesh/themes`.

**Message Catalog / Message Key**:
`defaultMessages` + the typed `BMeshMessageKey` union in `@bmesh/core`. Count-bearing keys accept CLDR variant records (only `other` required) resolved via `Intl.PluralRules`. `setMessages`/`setLocale` push runtime updates without recreating the **Grid**.

**Clearable Grid State Patch**:
`ClearableGridStatePatch<TRow>` — a derived mapped type (the persisted state minus `version`, all keys optional and explicit-`undefined`-able) accepted by `applyState(patch, { partial: true })`. A present key (incl. `undefined`) clears to default; an absent key is untouched.

**Selection Change Source**:
`selectionChange.source: 'api' | 'state' | 'patch' | 'view-change'` — distinguishes a user action from an auto-prune (delete) or auto-clear (view-query change).

### Finance workspace vocabulary

Terms introduced by the finance workspace master plan (`the master plan`, §2; ADR-0015..0028). Section references (§n) point to that plan. **Selection**, **View State**, **View Token**, **Linked Tables** and **Pinned Summary Row** are defined in their original sections above.

#### Fetching, cache and lifecycle

**Block**:
A fixed-size, aligned slice of the flat display list or of one group's (or parent row's) children: `[i*blockSize, (i+1)*blockSize)`. Keyed by `(canonicalQueryKey, scope, blockIndex)`. The unit of fetching, caching, pinning and eviction.

**Canonical Query Key**:
Stable string of the Query **without** `range`: filter (all slots AND-merged, normalised), search, sort (incl. nulls policy), groupBy, params, computed-column requests. Structural, order-normalised. The **row-block** key excludes `aggregations`; the totals key and the group-list key include them, so a totals-spec change refetches only totals and group nodes, never leaf blocks. A _duplicate fetch_ is a request for `(queryKey, scope, block)` while that block is in flight at the same epoch, or is resident, not stale and not errored; re-fetching after eviction, abort, error or a stale mark is not a duplicate (counted as `refetchAfterEviction`, not gated) (INV-1).

**FetchReason**:
The typed cause attached to every adapter request. Closed union (§7.4). A request cannot be constructed without one.

**Request Scheduler**:
App-owned, shared concurrency limiter with priorities and per-owner cancellation (§7.3). Type and factory live in `@bmesh/core` (re-exported by `@bmesh/adapter-kit`). One per route; injected into every grid on the page through `requestScheduler` (distinct from the existing frame/timer `scheduler` option).

**Block Cache Policy**:
Per-grid fetch policy: block size, overscan, prefetch, keep-alive, fling velocity, max blocks, max concurrency (§7.3).

**Epoch**:
Monotonic counter per block; a response applies only if `(queryKey, epoch)` still match (INV-3).

**Diagnostics Channel**:
Always-on event stream on `api.diagnostics` carrying `FetchDiagnostic` records and lifecycle events; dev builds add warnings (§7.4).

**gridKey**:
The only lifecycle key of `useGridApi`; a change destroys and recreates the grid. Nothing else does (INV-2).

#### Query and values

**Query Scope**:
`{ filter, search, params }` captured from the canonical Query; the universe a filter-described selection or an export refers to.

**Filter Slot**:
A named part of the effective filter (`scope`, `view`, `user`, `search`, `quick:<name>`), AND-merged canonically. Each slot is set independently. Persistence (§8.3.1): `scope` and `search` are never in a view; `view` is the lowering of `ViewState.filters`; `user` and `quick:*` (unless set with `{ persist: false }`) are stored in `ViewState.filterSlots`.

**Computed Column**:
A schema column whose value the server evaluates from an `expression` (Server VirtualColumns). Requested only while visible or referenced by filter/sort/groupBy/selection scope.

**Column Value Model**:
The per-column set of derived values with separate roles: display (`formatValue`/`renderCell`), `sortValue`, `filterValue`, `searchText`, `exportValue`, `copyValue`, and the server mapping `serverKey` (§7.15).

**Decimal String / Money**:
Exact decimal as a string (`"-1234.50"`) or BigInt minor units with a scale; never a JS float on the money path (INV-10).

**Dimensioned Aggregate**:
An aggregate split by a dimension field (e.g. `sum(amount) by currency`): a list of `{ dimension, value, count }`; values are decimal strings for money.

**Totals Row**:
A sticky footer row, aligned to the column layout, showing aggregates over **all rows matching the canonical query** (never the window, never the selection), optionally per dimension (currency), one line per dimension value. Values come from `GetRowsResponse.aggregates` or an aux request. Alternative footer: **Count Footer** (`Count N`, precision-aware).

#### Grouping and expansion

**Group Node**:
One group in the **Group Tree**, keyed by **Path Key**, owning its counts (`rowCount`, `childCount`, each nullable), aggregates (per dimension), adapter meta (e.g. Server `Variances`), status and its own paged child block cache. Existence never depends on cache residency of its parent's blocks.

**Group Path / Path Key**:
`GroupPath` = ordered `(field, value)` pairs root→node; `PathKey` = injective string encoding that keeps `null`, `""`, `"null"`, `NaN` and the empty Guid distinct.

**Expansion State**:
`{ defaults: ("collapsed"|"expanded")[] per level (last repeats), exceptions: Set<PathKey> }`. Expand-all/collapse-all are O(1). Exceptions survive refresh and eviction.

**Child Rows (tree rows)**:
Lazily loaded lines under a parent data row (`childCount > 0`), e.g. split items. Not groups; not selectable, not summed, not counted; navigable and openable.

#### Selection model

**Group Rule**:
A whole-group toggle `{ path, mode: "all"|"none", count, dataVersion }`; never redundant with its parent's effective mode.

**Selection Policy**:
Per-grid rules for what happens to a selection when the query changes (one `SelectionQueryMode` or one per facet `filter`/`search`/`params`/`groupBy`: `follow` / `narrow` / `clear` / `clear-if-described`), how Shift-range applies (`toggle-to-target` / `replace-layer`) and what a click on a partly selected group does (`select` / `invert-stored`) (§8.4).

**Materialise**:
Resolve a filter-described selection into rows, fetching `limit + 1`, returning `over-limit` rather than truncating (INV-4).

**Range Resolver**:
Core service that resolves the ids between a Shift-range anchor and focus over the current display order, fetching only gaps (§7.5).

#### Editing and drafts

**Draft Row**:
A not-yet-created row in the **Draft Band**, owned by a `DraftSource`; never part of the Query, selection, totals or counts (INV-18).

**Draft Band**:
A band of draft rows between the header and the body's scroller, inside the grid's column layout, outside sort/filter/virtualisation; rendered in every body state; capped at `maxDrafts` (default 500) per grid. It scrolls sideways with the body and has a vertical scroller of its own.

**Keep-on-top Rows**:
Real data rows (newly created, or changed rows reported by `applyPending`) shown at the top of the flat list, outside the sort, until a release trigger (sort/filter/search/groupBy change or refresh). Not used while grouped (a create then triggers one `refresh`, §8.12.7). Cap 500, oldest released first. An id in the band is omitted from the data list (never shown twice). Never used for inline edits.

**Edit Session**:
Headless state machine (`@bmesh/editing`) that owns which cell/row is editing, focus and the commit/cancel gestures. Values and validation come from a `DraftSource` (row mode) or an `onCellEdit` commit handler (cell mode).

#### Live refresh, interaction and layout

**Stale Mode (deferred live)**:
Live mode `defer`: patches and invalidations are queued; the grid exposes `stale`, `pendingCount`; `applyPending()` merges them keeping the scroll anchor and selection. Opposite: `apply` (today's behaviour).

**Interaction Options**:
Per-grid policy for row click (`open`/`replace`/`toggle`/`none`), context-menu selection, Escape, selection column, range limit (§7.7).

**Open Row**:
The row whose detail panel is open; rendered with `aria-current="true"`; set through `api.setOpenRow` / `onOpenRow`. Its row object is captured at open, refreshed by every fetch or patch carrying its id and never evicted (`api.getOpenRowData()`, INV-8).

**Density**:
Runtime `{ rowHeight, headerHeight?, groupRowHeight? }`; changing it never fetches and keeps the anchor row.

**Virtualizer**:
Core module owning offset↔index (prefix sums over variable heights), the scaled scroll domain above 10,000,000 px, anchoring and `scrollToRow`.
_Avoid_: "Renderer Mode" (retired; ADR-0004 was superseded by ADR-0019).

#### Retired terms

- **Renderer Mode**: ADR-0004's `Renderer`/`RowSizingStrategy` never existed in code. Use **Virtualizer** and the geometry API (ADR-0019).
- **MultiGrid Coordinator**, **MatchSet**, **Partner Row Highlight**: the 2-tuple coordinator and `<MultiGrid>` layout are deleted; `Match`/`MatchIndex` (mutable) return only with `linkHighlight`. Use **Linked Tables** (`@bmesh/multi-grid`; ADR-0020).
- **Explicit Selection** / **All-Matching Selection** (as separate kinds): replaced by the single scoped **Selection**; "explicit" is `base: "none"` with no rules, "all-matching" is `base: "all"`.
- "Avoid: totals row" (under **Pinned Summary Row**): removed; use **Totals Row** for aggregates over all matching rows.

## Relationships

- A **Grid** uses exactly one **Adapter**.
- An **Adapter** declares **Capabilities**; the grid offers controls that are the intersection of column-type-valid and capability-valid.
- A **Query** is composed of a **Range** + optional **Filter Expression** + **Sort Clauses** + **Group Clauses** + **Aggregations**.
- A **Filter Expression** is a tree of **Predicates** joined by boolean nodes.
- A **Predicate** references one **Column** by **Field** and applies one **Operator**.
- A **Patch** mutates one or more **Rows** identified by **Row ID**.
- A **Group Row** is the parent of zero or more child **Rows** (or sub-**Group Rows**) at the next group level.
- A **Detail Row** is anchored to exactly one data row and rendered below it when expanded.
- A **Selection** is one scoped value: a `base` (`none`/`all`) over a **Query Scope**, refined by **Group Rules** and id exceptions. One `toFilter()` encodes it for the server.
- **Linked Tables** sync column layout and horizontal scroll across N independent **Grids**; sort, filters, search, groupBy, selection, expansion and vertical scroll are never linked.
- A **Block** is the unit of fetching and caching, keyed by **Canonical Query Key**, scope and block index; every request carries a **FetchReason**.
- A **Group Node** is keyed by **Path Key** and owns its counts, aggregates and child **Blocks**.
- The **Virtualizer** turns row heights and scroll position into the window of rows to mount.
- A **Row Action** is bound to one row; a **Bulk Action** is bound to a **Selection**.
- **View State** is the serialisable part of **Grid State**; a **View Token** encodes one.
- **Grid State** is independent of the **Adapter** — applying a state to a new adapter instance is valid; restoring across adapters is the caller's problem.
- A **Theme** styles **Grid** instances; structural CSS in `@bmesh/react` ships visual-opinion-free.

## Example dialogue

> **Dev:** "When the user sorts a column, who does the sort?"
> **Domain expert:** "The grid sends a new **Query** with updated **Sort Clauses**. The **Adapter** is authoritative — it returns the sorted rows."
> **Dev:** "Even when a live **Patch** changes a cell that's the sort key?"
> **Domain expert:** "Especially then. The grid never silently reorders. The adapter must emit a `row-move` **Patch** alongside the cell update. **InMemoryAdapter** does this internally; same contract, server-authoritative."
> **Dev:** "And in a finance workspace with two grids — bank stmt on the left, ledger on the right — does sorting the left grid sort the right one?"
> **Domain expert:** "No. They are independent grids. **Linked Tables** only syncs column order/hidden/pinned/width for shared column ids and horizontal scroll. Sort, filters, search, groupBy, selection, expansion and vertical scroll are never linked."
> **Dev:** "Click 'Select all 1.2M breaks'?"
> **Domain expert:** "The **Selection** goes to `base: "all"` over the current **Query Scope**, with no exceptions. Render shows all loaded rows as selected. When the user clicks 'Write off' in the toolbar, the **Bulk Action** handler gets the selection's `toFilter()`; the handler calls its server's bulk endpoint with that filter expression, not a list of rowIds. Unticking one row records an id exception; the filter excludes it."
> **Dev:** "And if I change the density while that is on screen?"
> **Domain expert:** "The **Virtualizer** recomputes once and keeps the anchor row where it was. Nothing is fetched: every request needs a **FetchReason**, and a density change has none."

## Flagged ambiguities

- **"datasource"** was used early to mean both data-fetcher and data-cache. Resolved: **Adapter**. The adapter does more than source data (mutations, live updates, capabilities); the grid maintains its own row cache.
- **"field"** was overloaded across "key" and "computed value." Resolved: **Field** is `keyof TRow` (server-translatable); computed values use **ValueGetter** (client-only).
- **"page"** was used informally. Resolved: the contract speaks in **Range** (offset/limit or cursor). "Page" is a UI concept that doesn't survive viewports showing fractional rows.
- **"selected cell"** ambiguous between focused and selected. Resolved: **Focused Cell** = keyboard focus owner; **Range Selection** = visually highlighted area. A focused cell may or may not be selected.
- **"theme"** vs "design system": **Theme** is a CSS file; "design system" is informal shorthand for the visual conventions encoded by `@bmesh/themes`.
- **"action"** ambiguous between row-scoped and selection-scoped. Resolved: **Row Action** vs **Bulk Action**, both built from the same **Action** data shape.
- **"sync selection"** in multi-grid was ambiguous between "selecting on one side also selects on the other" and "visual indication only." Resolved: selection is never linked between grids (**Linked Tables** syncs column layout and horizontal scroll only). Cross-grid bulk-action targeting is the app's job.
- **"totals row"** was once ruled too narrow for pinned rows. Resolved: the two are separate. **Totals Row** is the sticky footer of aggregates over all matching rows; **Pinned Summary Row** stays for disclaimers and static rows.
- **"link"** was ambiguous between two grids kept in step and a recorded pairing of rows. Resolved: **Linked Tables** is the former; **Match** (deferred) is the latter.
- **"refresh"** was used for any reload. Resolved: a reload is only ever started for a **FetchReason**; view-only changes (density, locale, column width/order/pin/hide, selection, parent re-render) never fetch.
