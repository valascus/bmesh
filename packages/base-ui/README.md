# @bgrid/base-ui

**Tier: Optional UI default.** BaseUI-backed default controls for bgrid: column menus, header controls, filter chips, context menus, confirm dialogs, toolbars, and the export menu. `@bgrid/react` itself stays BaseUI-free; this package fills its neutral slots with accessible BaseUI implementations.

## Install

```sh
npm install @bgrid/base-ui @bgrid/react @bgrid/core @base-ui/react react react-dom
```

`@base-ui/react` (`^1.4.1`), `react` (`^19.0.0`), and `react-dom` (`^19.0.0`) are peer dependencies.

## Minimal example

Mount a BaseUI-backed slot through `@bgrid/react`'s neutral render props:

```tsx
import { BGrid, useGridApi } from "@bgrid/react";
import { BGridColumnHeaderControls } from "@bgrid/base-ui";

const api = useGridApi<Row>({ adapter, getRowId });

<BGrid
  api={api}
  renderColumnHeaderControls={(context) => <BGridColumnHeaderControls context={context} />}
/>;
```

## Docs

See the [bgrid documentation](https://bgrid-io.github.io/bgrid/) and the [headless vs batteries-included](https://bgrid-io.github.io/bgrid/headless-vs-batteries/) guide.
