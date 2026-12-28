# @bmesh/base-ui

**Tier: Optional UI default.** BaseUI-backed default controls for bmesh: column menus, header controls, filter chips, context menus, confirm dialogs, toolbars, and the export menu. `@bmesh/react` itself stays BaseUI-free; this package fills its neutral slots with accessible BaseUI implementations.

## Install

```sh
npm install @bmesh/base-ui @bmesh/react @bmesh/core @base-ui/react react react-dom
```

`@base-ui/react` (`^1.4.1`), `react` (`^19.0.0`), and `react-dom` (`^19.0.0`) are peer dependencies.

## DataGrid

`<DataGrid>` is `<BMesh api>` with the parts of this package wired together: toolbar with filter chips and bulk
bar, header menus, filter popovers, select-all banner, context menu, one confirm dialog and the announcements.
Each part can be `false` or a function of its context that draws another in its place.

```tsx
import { DataGrid } from "@bmesh/base-ui";
import { useGridApi } from "@bmesh/react";

const api = useGridApi<Row>({ adapter, getRowId });

<DataGrid api={api} aria-label="Items" bulkActions={bulkActions} />;
```

`rowActions` of the context menu default to those of the actions column. See the
[DataGrid guide](https://valascus.github.io/bmesh/data-grid/).

## One part by hand

Mount a BaseUI-backed slot through `@bmesh/react`'s neutral render props:

```tsx
import { BMesh, useGridApi } from "@bmesh/react";
import { BMeshColumnHeaderControls } from "@bmesh/base-ui";

const api = useGridApi<Row>({ adapter, getRowId });

<BMesh
  api={api}
  renderColumnHeaderControls={(context) => <BMeshColumnHeaderControls context={context} />}
/>;
```

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the [headless vs batteries-included](https://valascus.github.io/bmesh/headless-vs-batteries/) guide.
