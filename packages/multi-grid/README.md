# @bmesh/multi-grid

**Tier: Optional integration.** Linked tables for `bmesh`: opt-in links between N independent
grids. The app owns the layout. Framework-neutral; peer-depends on `@bmesh/core` only.

## Install

```sh
npm install @bmesh/multi-grid @bmesh/core
```

## Usage

```ts
import { linkColumns, linkScrollX } from "@bmesh/multi-grid";

const unlinkColumns = linkColumns([bankApi, ledgerApi]);
const unlinkScroll = linkScrollX([bankApi, ledgerApi]); // after both grids are mounted

// later
unlinkScroll();
unlinkColumns();
```

- `linkColumns(apis, options?)` syncs order, visibility, pins and widths of the shared columns.
  The first grid wins at the start (`winner`), then the last editor wins.
- `linkScrollX(apis, options?)` syncs the horizontal scroll offset in pixels, once per frame.

Sort, filters, search, grouping, selection, expansion and vertical scroll are never linked.

## Docs

See the [linked tables](https://valascus.github.io/bmesh/multi-grid/) guide, which also covers
migrating from `createMultiGrid` and `<MultiGrid>`.
