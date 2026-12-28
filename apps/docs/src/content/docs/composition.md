---
title: Composition parts and geometry
summary: BMesh.Root, Grid, Header, Body, Footer and Overlay; the geometry API; useGridApi option classes.
group: features
order: 3
---

## Parts

`<BMesh>` is a one-piece convenience built on compound parts. Compose the parts yourself when you
need app chrome (toolbar, chips, bulk bar) next to the grid:

```tsx
import { BMesh, useGridApi, useGridSelector, useGridLayout } from "@bmesh/react";

const api = useGridApi({ adapter, getRowId, density: { rowHeight: 32 } });

<BMesh.Root api={api}>
  <MyToolbar />                       {/* app chrome: inside Root, outside Grid */}
  <BMesh.Grid aria-label="Transactions">
    <BMesh.Header />
    <BMesh.Body renderEmpty={({ reason, clearFilters }) => …} />
    <BMesh.Footer mode="count" />
  </BMesh.Grid>
  <BMesh.Overlay reserve={{ bottom: true }}>
    <BulkBar />
  </BMesh.Overlay>
</BMesh.Root>
```

- `BMesh.Root` (`BMeshRootProps`) has no ARIA role. It provides the context (`BMeshProvider`,
  read with `useGridApiContext`), the stacking context, the shared live region, and the
  `data-density` / `data-look-banded` / `data-look-lines` attributes.
- `BMesh.Grid` (`BMeshGridProps`) is the only element with `role="grid"` or `role="treegrid"`. It
  carries `aria-rowcount`, `aria-colcount`, `aria-multiselectable` and `aria-busy`. Either
  `aria-label` or `aria-labelledby` is required: without one a dev build logs
  `missing-accessible-name`. Its only children are `BMesh.Header` (`BMeshHeaderProps`),
  `BMesh.Body` (`BMeshBodyProps`) and `BMesh.Footer` (`BMeshFooterProps`), so the Grid holds only
  rows and rowgroups in every state.
- `BMesh.Body` is always mounted. Loading, empty, no-results and error content render inside a
  `role="row"` > `role="gridcell"` wrapper with `aria-colspan`; skeleton rows are `aria-hidden`.
  The slot contexts are `GridErrorRenderContext` (`error`, `retry`, `hasRows`),
  `GridEmptyRenderContext` (`reason`, `hasFilter`, `activeSlots`, `clearFilters`),
  `GridBannerRenderContext` (a sticky banner row under the header), `GroupRowRenderContext` and
  `ChildRowsStatusRenderContext` (both filled in by P4).
- `BMesh.Footer` shows how many rows match: "About N" for an estimate, and nothing without a count. It
  takes a `BMeshFooterMode` (`"none"` hides it) or a `renderFooter(ctx: FooterRenderContext)`. For sums,
  put [`TotalsFooter`](../totals/) in its place.
- `BMesh.Overlay` (`BMeshOverlayProps`) renders inside Root. With `reserve`, its measured size
  becomes scroll padding on the Body, so the focused cell is never hidden behind it (WCAG 2.4.11).

The one-piece `<BMesh>` accepts the same slots plus `toolbar`, `footer` and `overlay`
(`BMeshChromeProps`), and `className` and `style` for its root: the element that needs the height, as in
`<BMesh style={{ height: 400 }} />`. `BMesh.Root` takes the same two.

## Your own cells and rows

`<BMesh>` takes `BMeshProps`: either an `api` of your own, or the options of `useGridApi` (`adapter`, `getRowId`
and so on), and in both cases the props of `BMeshChromeProps`. These include the slots (`BMeshSlots`).

A column draws its own content with `renderCell`. A column of `type: "custom"` can instead name a `subtype`,
and `customRenderers` (`CustomRendererRegistry`) says how to draw each one.

```tsx
import { BMesh, useGridApi, type CustomRendererRegistry } from "@bmesh/react";

// For the column { id: "badge", type: "custom", subtype: "badge", field: "status" }.
const customRenderers: CustomRendererRegistry<Row> = {
  badge: ({ value, ctx }) => <span data-selected={ctx.isSelected}>{String(value)}</span>,
};

const Items = () => {
  const api = useGridApi<Row>({ adapter, getRowId });
  return <BMesh api={api} aria-label="Items" customRenderers={customRenderers} />;
};
```

Both get `CellRendererProps`: `value`, `row`, `rowId`, `column` (a `NormalizedColumn`) and `ctx`, a
`RenderContext`: the `FormatContext`, `gridApi`, `isFocused`, `isSelected`, `isInRangeSelection` and, after a
live change, `lastChange` (`LastChange`: `previousValue`, `value` and a `PatchChangeDirection`, `"up"`, `"down"`
or `"neutral"`).

`renderDetail` draws the part under an opened row. It gets a `DetailRendererContext`: `api`, `row`, `rowId` and
`expanded`.

`useCellValue(rowId, columnId)` reads one cell in a component inside the grid and renders it again when that
cell changes. Outside, pass the api first: `useCellValue(api, rowId, columnId)`.

```tsx
import { useCellValue } from "@bmesh/react";

const Amount = ({ rowId }: { rowId: string }) => <>{String(useCellValue(api, rowId, "amount"))}</>;
```

`api.getRenderRow(rowId)` returns a `RenderRow`. Look at its `kind`: a `DataRenderRow` has the `row`, a
`GroupRenderRow` the `group` and `expanded`, a `DetailRenderRow` the `parentRowId`.

A shell of your own reads more from `api.getSnapshot()`. `rows` are the render rows of the window, and
`getRenderRowId(row)` of `@bmesh/core` is the id of one. `renderRowMetrics` (`RenderRowMetrics`) has their
`offsets`, `heights` and `totalHeight` in px. `pendingScrollRequest` (`PendingScrollRequest`: `rowId`, `opts`)
and `pendingFocusRequest` (`PendingFocusRequest`: `rowId`, `columnId`) are what the grid asks the shell to
scroll to or to focus; each has an `id` that tells a new request from the last one.

## Geometry

Geometry lives on a host attached to the api: `geometryOf(api)` from `@bmesh/core` returns a
`GridGeometryApi` with `getLayout()` (a `GridLayout` of Root-relative `GridRect`s, including
`topBand`), `getColumnRect`, `getRowRect`, `onLayout`, `getRowElement`/`getCellElement` (nullable,
never cache them), `scrollToRow` (a non-resident id is `not-found` and never fetches),
`setScrollLeft(px, { origin })` and `getScrollLeft()`. The React Root attaches a DOM
`GeometryProvider` that supplies `GeometryMeasurements` to the `GeometryHost`. For a shell of your own,
[`@bmesh/core/internal`](../internal/) has `createGeometryHost` and `sameLayout`, without a promise.

```tsx
import { geometryOf } from "@bmesh/core";
import { useGridLayout } from "@bmesh/react";

const plusLeft = useGridLayout((layout) => layout.body.x + layout.pinnedStartWidth);
// outside Root: useGridLayout(api, selector)
const rect = geometryOf(api).getColumnRect("amount"); // position a floating "+" button
```

`useColumnLayout(api)` gives the columns as they are drawn: the panes, and the widths with the room that amounts
need. Use it for rows of your own that have to line up with the columns.

## useGridApi option classes

`UseGridApiOptions` sorts every option into one class:

| Class                   | Options                                                                                                                       | Rule                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Read once per `gridKey` | All that are not below: `initialState`, `getRowId`, `rowHeight`, `childRows`, `requestScheduler`, [`editing`](../editing/), … | A later change is ignored with a dev warning, `option-ignored:<name>` or `getRowId-changed`.    |
| Latest-ref              | `columns`, `announcer`, `getTestId`, `portalContainer`, `clock`, function members of `interaction`                            | Read at call time.                                                                              |
| Controlled by value     | `adapter`, `enabled`, `density`, `look`, `selectionPolicy`, scalar members of `interaction`                                   | Compared each render; a changed value is applied in place, an equal one does nothing.           |
| Followed                | `locale`, `messages`, `pinnedTop`, `pinnedBottom`, `rowClassName`, `rowClassRules`, `rowStyle`                                | As controlled, without a read; the setters stay open and keep their say until the prop changes. |

The mode of `live` and what `totals` sums follow their prop too. See
[Options that change later](../lifecycle/#options-that-change-later).

While a controlled option is supplied, the prop is the only writer: the matching setter returns
`validation` with code `controlled-option`. Leave the option `undefined` to drive it from the API.

Menus and popovers render into `portalContainer`: it reaches header, filter and toolbar slot
contexts as `portalContainer`, and `usePortalContainer(api)` reads it anywhere.

Make that element before the first render:

```tsx
const [container] = useState(() => document.createElement("div"));
const place = useRef<HTMLDivElement>(null);
useLayoutEffect(() => place.current?.append(container), [container]);
const api = useGridApi({ adapter, getRowId, portalContainer: container });

return (
  <div data-bmesh-theme="light">
    <BMesh api={api} />
    <div ref={place} />
  </div>
);
```

With `const [container, setContainer] = useState(null)` and `ref={setContainer}` the element is known only
after the first render, and the whole page renders again before its first rows: every grid, toolbar and
header menu. In development the grid warns about it (`portal-container-late`). On a server, where there is no
`document`, start with `null` there only.

In a shadow root the grid works as in a page. Render it there, and do not move it there later. Put the style
sheets into the root and `data-bmesh-theme` on an element in it, and give a `portalContainer` that is in it too:
else menus and dialogs open in the `<body>`, without those styles. `printGrid()` needs its `root` there. A `dir`
outside of the root counts.

In a shadow root that is itself in another one, a screen reader does not find an open confirm dialog of
`@bmesh/base-ui`: Base UI looks out of one root only. Give a `portalContainer` in the outer root there.

Test ids come from `getTestId(part: GridPart)`. Use `useTestId(api, part)` to read one, and
`rowCheckboxPart(absoluteRowIndex)` for row checkboxes:

```ts
import { useGridApi } from "@bmesh/react";

useGridApi({ adapter, getRowId, getTestId: (part) => `orders-${part}` });
// "orders-select-all", "orders-row-12-checkbox" (rowCheckboxPart(12))
```
