# @hbfs-grid/base-ui

**Tier: Optional UI default.** BaseUI-backed default controls for hbfs-grid: column menus, header controls, filter chips, context menus, confirm dialogs, toolbars, and the export menu. `@hbfs-grid/react` itself stays BaseUI-free; this package fills its neutral slots with accessible BaseUI implementations.

## Install

```sh
npm install @hbfs-grid/base-ui @hbfs-grid/react @hbfs-grid/core @base-ui/react react react-dom
```

`@base-ui/react` (`^1.4.1`), `react` (`^19.0.0`), and `react-dom` (`^19.0.0`) are peer dependencies.

## Minimal example

Mount a BaseUI-backed slot through `@hbfs-grid/react`'s neutral render props:

```tsx
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import { HBFSGridColumnHeaderControls } from "@hbfs-grid/base-ui";

const api = useGridApi<Row>({ adapter, getRowId });

<HBFSGrid
  api={api}
  renderColumnHeaderControls={(context) => <HBFSGridColumnHeaderControls context={context} />}
/>;
```

## Docs

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the [headless vs batteries-included](https://hbfs-grid-io.github.io/hbfs-grid/headless-vs-batteries/) guide.
