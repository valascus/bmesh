# Live updates

bmesh applies adapter patches on an animation-frame batch. Cell updates coalesce
per `(rowId, field)`; structural patches (`row-insert | row-delete | row-move`)
preserve order and never silently reorder rows — the adapter is authoritative
(ADR-0003). The patch queue, RAF batching, coalescing, and structural ordering are
owned by `@bmesh/core`; the per-cell flash and `RenderContext.lastChange` are
applied by `@bmesh/react`; the flash colors and `@keyframes` live in `@bmesh/themes`.

## Driving updates

Any adapter that implements the optional `subscribe(observer)` slot can push
patches. The reference `InMemoryAdapter` emits a coherent patch sequence whenever
you call `setData(nextRows)`:

```ts
const adapter = new InMemoryAdapter<Row>({ rows, columns, getRowId });
// Re-publish the dataset; the adapter diffs and emits cell-update / row-* patches.
adapter.setData(nextRows);
```

### Structural patches are steps

Your own adapter has to send inserts, deletes and moves as successive steps:

- Each index refers to the list as it is after all patches before it, also those of earlier pushes.
- Do not send a move for a row that only shifts because of another change.
- A move takes the row out at `fromIndex` and puts it in at `toIndex` of what is left.
- The list is the result of the last query of the grid: all rows that match, in their order.

```ts
// [a, b, c, d] → [x, a, d, b]
observer.onPatches?.([
  { kind: "row-delete", rowId: "c", row: c, index: 2 }, // [a, b, d]
  { kind: "row-move", rowId: "d", fromIndex: 2, toIndex: 1 }, // [a, d, b]
  { kind: "row-insert", rowId: "x", row: x, index: 0 }, // [x, a, d, b]
]);
```

Pass the query that the indices are about as the second argument: `onPatches(patches, query)`. Without it
the grid takes the last query that it asked for. A grid that shows another query reads its rows again for an
insert, a delete, a move, or a new value of a field that its own query names. An empty list says that rows
changed that the query does not show. If you do not know the places, call `observer.onInvalidate()` instead. With cursor pages, a cursor is a place between two rows, and the next page starts there: also when rows
before it came or went, and when the row before it was deleted or moved. If you cannot tell where the
place is now, answer with an error and call `onInvalidate()`. Never skip rows. In development, the grid warns (console and `api.diagnostics.subscribeWarnings`, kind
`contradicting-patches`) when the indices cannot be steps. `refresh()` puts the list right.

The grid never re-renders the whole viewport for a value change — the cell's text
node is mutated in place on the `(rowId, field)` subscription tick.

## Flash on change

When a cell value changes via a patch, `@bmesh/react` writes a
`data-bmesh-cell-flash="up" | "down" | "neutral"` attribute on the public
`.bmesh-cell` box (via the T0.4 imperative composer). `@bmesh/themes` animates it
(up = success tone, down = danger tone, neutral = accent) and disables the animation
under `prefers-reduced-motion`. The animation timing is the structural
`--bmesh-cell-flash-duration` token (600ms default) in `tokens.css`; the colors live
in `light.css` / `dark.css`.

The direction is the **net** change of a coalesced burst: `10 → 20 → 10` produces
no flash, while `10 → 20 → 30` produces a single "up" flash. The first patch's
`previousValue` is compared against the last patch's `value`; equal net values emit
nothing.

When a pooled cell node recycles to a different `rowId`, any pending flash timer is
cancelled so an index-keyed node never flashes for the wrong row.

Read the same delta programmatically:

```ts
const change = api.getLastChange(rowId, "amount");
// { previousValue: 10, value: 30, direction: "up" } | undefined
```

Custom and registered cell renderers receive it on `ctx.lastChange`:

```tsx
const renderCell = ({ value, ctx }: CellRendererProps<Row>) => (
  <span data-direction={ctx.lastChange?.direction}>{String(value)}</span>
);
```

## Grouped views

A grouped view is server-authoritative on the whole rollup. A new value shows at once, and the groups are read
again only when the view names its field (filter, groups, sort, sums): at once, then at most once a second
(ADR-0003). Anything else that a group row shows needs a `group-update` or `onInvalidate`.

## Backpressure

Under extreme load the patch queue sheds its buffer and asks the adapter to refetch.
Subscribe to `api.events.liveBackpressure` to show a "catching up" indicator while
the grid re-syncs:

```ts
const unsubscribe = api.events.liveBackpressure.subscribe((event) => {
  // event.reason === "patch-queue-overwhelmed"
  showCatchingUpIndicator();
});
```

## Deferred (v2)

Editing / `writeCells`, undo/redo, presence, and fine-grained in-place patching of
grouped views (their order and counts) are out of scope (ADR-0003).
