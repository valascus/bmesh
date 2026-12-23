# Actions, context menu, and bulk toolbar

bmesh ships row actions, three context-menu event channels, and a selection-aware bulk
toolbar. As with the rest of the grid, the logic and contracts live in `@bmesh/core`,
`@bmesh/react` exposes neutral slots/hooks (and never imports BaseUI), and `@bmesh/base-ui`
mounts the BaseUI-backed defaults. Everything works headless with zero optional packages.

## The actions column

Add an actions column with `type: "actions"` and an `actions` array of `RowAction<TRow>`:

```ts
const columns: ColumnDef<Row>[] = [
  // ...other columns
  {
    id: "actions",
    type: "actions",
    header: "Actions",
    width: 200,
    pinned: "end",
    actions: [
      { id: "review", label: "Review", scope: "row", tone: "info", onClick: (row, ctx) => { /* ... */ } },
      { id: "escalate", label: "Escalate", scope: "row", tone: "warning", requiresConfirm: true, onClick: (row, ctx) => { /* ... */ } },
    ],
  },
];
```

### `RowAction` / `BulkAction` model

Both extend `ActionBase` (`id`, `label`, optional `icon`, `tone`, `requiresConfirm`):

| Field | Row action | Bulk action |
| --- | --- | --- |
| `scope` | `"row"` | `"bulk"` |
| `visible?` | `(row, ctx) => boolean` | `(selection, ctx) => boolean` |
| `disabled?` | `(row, ctx) => boolean` | `(selection, ctx) => boolean` |
| `disabledReason?` | `(row, ctx) => string \| undefined` | none: see `DisabledState` |
| `onClick` | `(row, ctx) => void \| Promise<void>` | `(selection, ctx) => void \| Promise<void>` |

`tone` is the reserved five-tone set (`danger`, `success`, `warning`, `info`, `neutral`) and
maps to the `bmesh-cell-tone-*` class names styled by `@bmesh/themes/conditional.css`.

### `ActionContext`

Every `onClick`/`visible`/`disabled` callback receives a typed `ctx`:

```ts
interface ActionContext<TRow> {
  gridApi: GridApi<TRow>;
  refresh: () => void;   // re-fetch the currently loaded ranges after a mutation
  closeMenu: () => void; // close the menu/dialog the action ran from (no-op for inline buttons)
}
```

### Inline-vs-kebab layout (`actionsDisplayMax`)

The grid renders up to `actionsDisplayMax` inline buttons (default **2**); beyond that it
collapses to a neutral kebab disclosure. Override the threshold through the `BMesh`
`actionsDisplayMax` slot prop. Pure `resolveRowActionState` / `resolveBulkActionState`
helpers in `@bmesh/core` decide visibility and enablement.

The open menu is a popover in the browser's top layer, so neither its cell nor the grid clips it. CSS
places it at its button and moves it with a scroll; while the button is scrolled out of the grid, the
menu is away too. In Firefox that holds for the scroll of the grid itself, not for a box around the grid that
scrolls: there the menu follows its button and stays visible until something closes it.

One menu is open at a time. A press elsewhere closes it, and it scrolls when it is higher than the room in
the window.

### Async affordances

While an `onClick` promise is in flight the action button is `disabled` and gets
`aria-busy="true"`. A second click on a pending action is a no-op. If `onClick` rejects, the
runner clears pending and emits a `GridWarningEvent` of `kind: "action-failed"`
(`scope`, `actionId`, `reason: "rejected"`). The pending finite-state machine lives in the
React `createActionRunner`.

### `requiresConfirm`

`requiresConfirm` is the **only** confirmation layer (ADR-0007). When an `ActionsCell` is
given a `requestConfirm` callback, a `requiresConfirm` action awaits the user's choice and
only runs on `true`. Pair it with `useConfirmDialogState` and `@bmesh/base-ui`'s
`BMeshConfirmDialog`. If the target row is removed while the dialog is open,
`dismiss()` resolves the request as `false` so the action never fires; the consuming mount
emits a `GridWarningEvent` of `kind: "action-confirm-dismissed"` (`reason: "target-removed"`).

## Context-menu events

The grid emits three context-menu event channels, each carrying a viewport-anchored rect and
a `preventDefault` flag a listener can set to suppress the native browser menu:

| Channel | Payload |
| --- | --- |
| `api.events.cellContextMenu` | `{ rowId, columnId, anchor, preventDefault }` |
| `api.events.rowContextMenu` | `{ rowId, anchor, preventDefault }` |
| `api.events.headerContextMenu` | `{ columnId, anchor, preventDefault }` |

`anchor` is `{ x, y, width, height }`. Right-clicking a genuinely unselected row selects it
first; a row that already belongs to an all-matching selection is **left untouched** so the
bulk scope is not demoted.

> **Header context menu (follow-up).** The headless `BMeshContextMenu` renders a surface only
> for `row` and `cell` targets. `useContextMenuState` records the `header` target descriptor but
> does **not** call `preventDefault` for it, so the browser's native menu still appears when you
> right-click a header. Reusing the Phase 5 column menu (`BMeshColumnMenu`) as a controlled,
> anchor-positioned surface for the `header` target is a documented follow-up; until then,
> right-clicking a header falls back to the native menu rather than showing nothing.

### Keyboard parity

`Shift+F10` and the dedicated ContextMenu key both emit a `cellContextMenu` event anchored at
the focused cell, so the menu is reachable without a pointer.

### React hooks

`@bmesh/react` exposes two neutral hooks:

- `useContextMenuState(api)` → `{ menu, close }`. Subscribes to all three channels and stores
  the open `OpenContextMenu` descriptor. It sets `preventDefault` for `row`/`cell` targets (whose
  surfaces the headless menu renders) but **not** for `header` (see the follow-up note above), so
  the native menu still shows for headers.
- `useConfirmDialogState(api?)` → `{ pending, request, resolve, dismiss }`. A promise-based
  confirm gate (`request` returns `Promise<boolean>`). When passed the `api` and a request that
  carries a `rowId`, the dialog auto-dismisses (resolving `false`) and emits an
  `action-confirm-dismissed` warning if the target row is removed while the dialog is open
  (ADR-0007), so a `requiresConfirm` action never runs against a deleted target.

## Selection-aware bulk toolbar

`BMeshToolbar` (in `@bmesh/react`) exposes a `GridToolbarContext` to its `renderStart` /
`renderEnd` slots. The `selection` sub-context is **selection-kind-agnostic** from day one:

```ts
interface GridToolbarSelectionContext<TRow> {
  selection: Selection<TRow>;
  count: number | undefined;            // precision-driven via core getSelectedRowCount
  precision: TotalCountPrecision;       // "exact" | "approximate" | "none"
  isAllMatching: boolean;
  selectedAggregates?: undefined;       // reserved (ADR-0007) — always undefined in v1
  clear: () => void;
}
```

Declare `bulkActions` on the toolbar and run them through `context.runBulkAction(action)`.
Each handler receives the current selection and an `ActionContext`. An explicit selection
iterates `selection.rowIds`; an all-matching selection hands `selection.scope.filter` to a
server bulk endpoint. Success is announced through an optional `onAnnounce` live-region setter
via the `grid.bulkActionRun` message key — **only when the action's `onClick` resolves**; a
rejected handler emits an `action-failed` warning instead and is not announced as a success.
When the selected count is unknown (`none` precision), a count-less `grid.bulkActionRunNoCount`
message is used instead of falsely claiming "0 rows". `context.isBulkActionPending(actionId)`
reports in-flight state so a toolbar can mark the button `aria-busy`/`disabled` while it runs.

There are **no aggregates over the selection** in v1 (ADR-0007): `selectedAggregates` is a
reserved-`undefined` seam.

## All-matching scope (T0.2)

The all-matching selection variant is **filter-only**: `AllMatchingScope<TRow> = { filter? }`.
No range, sort, groupBy, or aggregation participates. `buildAllMatchingScope({ getEffectiveFilter })`
produces it from the effective view filter (`gridApi.getEffectiveFilter()`). Pure helpers
`isRowSelected(selection, rowId)` and `getSelectedRowCount(selection, totalCount, precision)`
drive membership and count; membership is enforced over **data rows only** at the cell and
row call sites.

## Headless vs `@bmesh/base-ui`

The shell works with zero optional packages — actions render as bare `<button>`s, the kebab
is a bare disclosure, and you can subscribe to the context-menu events to mount your own
menu. Or install `@bmesh/base-ui` for the batteries-included BaseUI defaults:

- `BMeshContextMenu` — BaseUI `Menu` mounted at the event's anchor rect for `row`/`cell`
  targets (returns nothing for `header`). Pass `requestConfirm` so menu-triggered actions that
  declare `requiresConfirm` gate on the confirm dialog, exactly like the inline action buttons.
- `BMeshConfirmDialog` — BaseUI `AlertDialog` driven by `useConfirmDialogState`.
- `BMeshBulkToolbar` — styled selection toolbar with per-action buttons (each `aria-busy` while
  pending) and a clear button.

To gate `requiresConfirm` row actions on the dialog, pass the same `requestConfirm` callback to
both `<BMesh requestConfirm={confirm.request} />` (the inline action buttons / kebab) and
`<BMeshContextMenu requestConfirm={confirm.request} />` (the right-click menu), where
`confirm = useConfirmDialogState(api)`.

`@bmesh/react` never depends on BaseUI; only `@bmesh/base-ui` carries the BaseUI peer.

## Worked example

`apps/examples/src/basic.tsx` wires all of the above: a `review` + `escalate` (confirm) row
action set, a `writeOff` bulk action, `useContextMenuState`/`useConfirmDialogState`, the
`BMeshContextMenu`/`BMeshConfirmDialog`/`BMeshBulkToolbar` defaults, and a live region for
bulk-action announcements. Playwright + axe coverage lives in
`apps/examples/tests/bmesh-actions.spec.ts`.
