# hbfs-grid

An opinionated, framework-agnostic data-grid for large datasets, especially finance. Ships a headless TypeScript core plus a React shell, with separately-installable backend "adapters." v1 targets readiness for finance platforms, with architectural seams for larger financial-services workloads.

## Language

### Core abstractions

**Adapter**:
A class implementing the contract for fetching, sorting, filtering, grouping, mutating, exporting, and live-streaming rows from a specific backend. Declares its **Capabilities**.
_Avoid_: datasource, row source, backend, provider.

**InMemoryAdapter**:
Built-in **Adapter** that operates on a pre-fetched array, implementing the same contract as remote adapters (filter/sort/group/agg done locally).

**Capability**:
A flag advertised by an **Adapter** declaring what it supports — filter operators, random access vs cursor pagination, `totalCount` precision, grouping, aggregations, live updates, mutations, pinned rows, export formats, select-all-across-pages. The grid degrades UX honestly based on capabilities; it never offers a control the adapter cannot honor.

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
A view-only configuration applied to a **Schema Column** matched by `id`. Carries presentation (label, alignment, formatter, custom renderer, width, pinning) but never schema facts. Attempts to change `type`, `field`, or the queryable operator set fail at grid construction with a `validation` **GridError**.
_Avoid_: "column override" (implies it can change schema; it cannot).

**View-only Column**:
A **Column Definition** declared by the grid whose `id` does not match any **Schema Column**. Must be either `type: "actions"` or `type: "custom"` without a `field` — any other shape (including a `field` reference) is rejected at construction. Renders values but is never referenced in a **Query**. Saved **Grid State** that sorts, filters, groups, or aggregates by a View-only Column fails validation and the previous query state is retained. Normalized columns expose derived copyability for downstream copy/export shells: field-backed Schema Columns are copyable, Schema Columns without a `field` are not copyable even when they have a `valueGetter`, View-only custom columns are copyable only when they have a `valueGetter`, and Actions Columns are not copyable.

**Actions Column**:
A built-in **View-only Column** of type `"actions"` containing a list of **Row Actions**. Renders as inline buttons or a kebab menu.

**Field**:
A top-level key into the row (`keyof TRow`). Server-translatable.
_Avoid_: "accessor" (a TanStack term that conflates field with computed value).

**ValueGetter**:
A function `(row) => unknown` for computed or nested column values. **ValueGetter** columns are client-only by default — the adapter doesn't see them in **Queries**. A ValueGetter on a **Column Overlay** is display-only; it does not replace the schema's authoritative value used for query semantics.

**Dotted Path**:
A string like `"instrument.symbol"` usable as a **Field** only when the **Adapter** advertises `capabilities.dottedPaths: true`.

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
The discriminated union used by renderers for body rows. Its top-level `kind` field is reserved by hbfs-grid (`"data"`, `"group"`, and later `"detail"`); application row data may still contain its own `kind` property inside the nested `row` value.

**Pinned Summary Row**:
A row anchored to the top or bottom of the viewport, supplied by `adapter.getRows(...).pinnedTop` / `pinnedBottom` or by app-supplied static config. Does not participate in selection, sort, filter, group, or live **Patches**.
Pinned rows are not body render rows and are not addressable through body-row APIs or the generic `data-hbfs-grid-row-id` selector; React panels expose `data-hbfs-grid-pinned-row-id` for pinned-row-specific tests and styling.
_Avoid_: "totals row" (too narrow — pinned rows aren't only totals).

### Live updates

**Patch**:
A live-update event emitted by `adapter.subscribe()`. Discriminated union: `cell-update | row-update | row-insert | row-delete | row-move`. Plus an `onInvalidate` channel as escape hatch.

**Backpressure Coalescing**:
The grid's behavior when **Patches** arrive faster than render budget: drop intermediate `cell-update` patches for the same `(rowId, field)`, never coalesce structural patches (insert/delete/move).

### Selection

**Selection**:
The current selection state of a **Grid**. One of two **kinds**:
- **Explicit Selection**: a `Set<Row ID>` of selected rows plus optional **Range Selection** cells.
- **All-Matching Selection** (a.k.a. **Virtual Selection**): a stored **All-Matching Scope** (`{ filter? }` — programmatic AND column filters pre-merged, *not* a full **Query**, since a Query's range is meaningless here) plus a `Set<Row ID>` of *excluded* rows. Used for "select all 1.2M matching" workflows. Adapter must advertise `capabilities.selectAllAcrossPages`; the scope's filter must canonically equal the active filter at every ingress (initialState, applyState, setSelection) or it is rejected (`setSelection`) / auto-cleared (state restore).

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
An **Action** applied to the current **Selection**, surfaced via the `<GridToolbar>`. May receive either kind of **Selection** — handlers acting on an **All-Matching Selection** typically pass the **Query** to a server bulk endpoint rather than iterating rowIds.

### Rendering & styling

**Renderer Mode**:
A swappable strategy for row sizing and output. MVP: `FixedHeightDomRenderer` for data rows + bounded variable-height for **Detail Rows**. Reserved future modes: `MeasuredHeightDomRenderer`, `CanvasRenderer`.

**Pinned Column**:
A column rendered in a sticky scroll container anchored to inline-start or inline-end. RTL-aware via CSS logical properties.

**Tone**:
A semantic visual category — `danger | success | warning | info | neutral` — used by **Finance Cell Renderers** and theme tokens. Decouples meaning from specific colors so different **Themes** can paint tones differently.

**Finance Cell Renderer**:
A built-in cell renderer shipped in `@hbfs-grid/finance` for common finance patterns — **Status Badge**, **Confidence Cell**, **Delta Cell**. Each maps configuration to a **Tone** and a layout.

### Multi-grid coordination

**MultiGrid Coordinator**:
An external object (in `@hbfs-grid/multi-grid`) that synchronizes 2+ **Grid** instances. Owns the **MatchSet** and propagates scroll, focus, and partner-row highlighting between grids. Layout options: side-by-side or stacked.

**Match**:
A recorded link between rows in two **Grids** within a finance view. Shape: `{ id, leftIds: string[], rightIds: string[], confidence?, status, reason? }`. Supports 1:1, 1:N, N:1, and N:M cardinalities.

**MatchSet**:
A collection of all **Matches** for a **MultiGrid Coordinator**, indexed for `getMatchesForLeft(rowId)` / `getMatchesForRight(rowId)` lookups. Source: app-supplied, adapter-supplied, or computed.

**Partner Row Highlight**:
The CSS class applied by the coordinator to rows on the opposite grid that are paired with a focused/selected row on the current grid. Distinct from **Selection** — does not propagate bulk-action targeting.

### State

**Grid State**:
A versioned JSON snapshot of all user-facing grid configuration — columns (order, widths, visibility, pinning), sort, filter, groupBy, expandedGroups, expandedDetail, selection. Serializable for saved views and URL sync. Excludes transient state (focus, scroll, loading).

**Theme**:
A CSS file that styles the structural class names by setting `--hbfs-grid-*` design tokens. Lives in `@hbfs-grid/themes`. Multiple themes can coexist; user themes override token values.

### Phases 10–22 vocabulary

Terms introduced by the Phases 10–22 design (`docs/plans/2026-06-02-phases-10-22-design.md`; ADR-0011..0014).

**Adapter Kit**:
Optional `@hbfs-grid/adapter-kit` — base helpers (capability defaulting, `AbortSignal` wiring, HTTP-error→`GridError`, group-tree→**Group Row** reconstruction, aggregation re-keying, pagination) plus `createCallbackAdapter`. The shipped adapters build on it; the contract test suite is re-exported from `@hbfs-grid/adapter-kit/testing`.

**Callback Adapter**:
An **Adapter** produced by supplying a function per operation via `createCallbackAdapter`. The backend-agnostic escape hatch.

**DataSourceLoader Adapter**:
`@hbfs-grid/adapter-devextreme-datasource-loader` — speaks the `DevExtreme.AspNet.Data` `DataSourceLoader` `loadOptions`-over-HTTP protocol through a structural `DataSourceLoaderStore` seam. The OData wire flavor (`@hbfs-grid/adapter-devextreme-odata`) is deferred to v2.

**Export Request**:
A viewport-independent export descriptor: **Query** fields minus `range`, plus `scope`, optional `selection` payload, `format`, `includePinned?`. For an all-matching selection the payload carries only `excludedRowIds`; the matched set is `request.filter`, which adapters treat as authoritative.

**Group Count**:
`GetRowsResponse.groupCount` — count of top-level groups, distinct from `totalCount` (logical leaf rows). Drives grouped pagination and scroll extent; both counts are scoped to the parent in a child query.

**Positioner Host / Semantic Box**:
Virtualization geometry lives on private hbfs-grid-owned **positioner hosts** (`.hbfs-grid-row-positioner`, `.hbfs-grid-pinned-row-positioner`, and the main-cell `.hbfs-grid-cell-positioner`); the public **semantic boxes** (`.hbfs-grid-row`, `.hbfs-grid-pinned-row`, `.hbfs-grid-cell`) receive consumer `rowStyle`/`cellStyle`, classes, and highlights. Pinned-column cells are direct semantic cells (no positioner). Virtualization safety holds by construction — no style denylist.

**Class/Attribute/Style Composer**:
The single imperative writer (ADR-0014) that, on the subscription tick, writes built-in → conditional → highlight classes and consumer styles to the **semantic box** (never the host), sets the flash `data-hbfs-grid-cell-flash` attribute, and clears stale style keys on recycle.

**Tone Class**:
`hbfs-grid-cell-tone-*` / `hbfs-grid-row-tone-*` — the stable, additive class-name contract paired with ADR-0010 **Tone** tokens. Structural (no color) in `@hbfs-grid/react`; colored in `@hbfs-grid/themes`.

**Message Catalog / Message Key**:
`defaultMessages` + the typed `HBFSGridMessageKey` union in `@hbfs-grid/core`. Count-bearing keys accept CLDR variant records (only `other` required) resolved via `Intl.PluralRules`. `setMessages`/`setLocale` push runtime updates without recreating the **Grid**.

**Clearable Grid State Patch**:
`ClearableGridStatePatch<TRow>` — a derived mapped type (the persisted state minus `version`, all keys optional and explicit-`undefined`-able) accepted by `applyState(patch, { partial: true })`. A present key (incl. `undefined`) clears to default; an absent key is untouched.

**Selection Change Source**:
`selectionChange.source: 'api' | 'state' | 'patch' | 'view-change'` — distinguishes a user action from an auto-prune (delete) or auto-clear (view-query change).

## Relationships

- A **Grid** uses exactly one **Adapter**.
- An **Adapter** declares **Capabilities**; the grid offers controls that are the intersection of column-type-valid and capability-valid.
- A **Query** is composed of a **Range** + optional **Filter Expression** + **Sort Clauses** + **Group Clauses** + **Aggregations**.
- A **Filter Expression** is a tree of **Predicates** joined by boolean nodes.
- A **Predicate** references one **Column** by **Field** and applies one **Operator**.
- A **Patch** mutates one or more **Rows** identified by **Row ID**.
- A **Group Row** is the parent of zero or more child **Rows** (or sub-**Group Rows**) at the next group level.
- A **Detail Row** is anchored to exactly one data row and rendered below it when expanded.
- A **Selection** is either **Explicit** (rowIds + ranges) or **All-Matching** (query + excluded set) — never both kinds at once.
- A **MultiGrid Coordinator** synchronizes 2+ **Grids** and owns one **MatchSet**.
- A **Match** belongs to exactly one **MatchSet** and references rows in two **Grids** by **Row ID**.
- A **Row Action** is bound to one row; a **Bulk Action** is bound to a **Selection**.
- **Grid State** is independent of the **Adapter** — applying a state to a new adapter instance is valid; restoring across adapters is the caller's problem.
- A **Theme** styles **Grid** instances; structural CSS in `@hbfs-grid/react` ships visual-opinion-free.

## Example dialogue

> **Dev:** "When the user sorts a column, who does the sort?"
> **Domain expert:** "The grid sends a new **Query** with updated **Sort Clauses**. The **Adapter** is authoritative — it returns the sorted rows."
> **Dev:** "Even when a live **Patch** changes a cell that's the sort key?"
> **Domain expert:** "Especially then. The grid never silently reorders. The adapter must emit a `row-move` **Patch** alongside the cell update. **InMemoryAdapter** does this internally; same contract, server-authoritative."
> **Dev:** "And in a finance view with two grids — bank stmt on the left, ledger on the right — when I click an unmatched bank credit, does the right grid scroll?"
> **Domain expert:** "Yes, if the **MultiGrid Coordinator** has the **Match** for that **Row ID** in its **MatchSet**. The pair on the right scrolls into view and gets the **Partner Row Highlight** class. The right grid's actual **Selection** doesn't change — that would corrupt bulk-action semantics. The highlight is purely visual."
> **Dev:** "What if the credit splits into three ledger entries?"
> **Domain expert:** "Then the **Match** has one `leftId` and three `rightIds`. All three partner rows get highlighted; the coordinator scrolls to the first."
> **Dev:** "Click 'Select all 1.2M breaks'?"
> **Domain expert:** "**All-Matching Selection** — the grid stores the current **Query** and an empty excluded set. Render shows all loaded rows as selected. When the user clicks 'Write off' in the toolbar, the **Bulk Action** handler receives the **Query**; the handler calls its server's bulk endpoint with the filter expression, not a list of rowIds."

## Flagged ambiguities

- **"datasource"** was used early to mean both data-fetcher and data-cache. Resolved: **Adapter**. The adapter does more than source data (mutations, live updates, capabilities); the grid maintains its own row cache.
- **"field"** was overloaded across "key" and "computed value." Resolved: **Field** is `keyof TRow` (server-translatable); computed values use **ValueGetter** (client-only unless `dottedPaths` capability).
- **"page"** was used informally. Resolved: the contract speaks in **Range** (offset/limit or cursor). "Page" is a UI concept that doesn't survive viewports showing fractional rows.
- **"selected cell"** ambiguous between focused and selected. Resolved: **Focused Cell** = keyboard focus owner; **Range Selection** = visually highlighted area. A focused cell may or may not be selected.
- **"theme"** vs "design system": **Theme** is a CSS file; "design system" is informal shorthand for the visual conventions encoded by `@hbfs-grid/themes`.
- **"action"** ambiguous between row-scoped and selection-scoped. Resolved: **Row Action** vs **Bulk Action**, both built from the same **Action** data shape.
- **"sync selection"** in multi-grid was ambiguous between "selecting on one side also selects on the other" and "visual indication only." Resolved: default is **Partner Row Highlight** (visual class, not selection state). Cross-grid bulk-action targeting is not a v1 feature.
- **"totals row"** is too narrow. Resolved: **Pinned Summary Row** — pinned rows aren't only totals (could be disclaimers, headers, alerts).
- **"link"** between matched rows was ambiguous between data model and visual treatment. Resolved: **Match** is the data; **Partner Row Highlight** is the visual treatment.
