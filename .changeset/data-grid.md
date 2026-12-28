---
"@bmesh/base-ui": minor
"@bmesh/react": minor
---

New: `<DataGrid api>` in `@bmesh/base-ui` is `<BMesh api>` with the toolbar (filter chips and bulk bar), header menus, filter popovers, select-all banner, context menu, one confirm dialog and the announcement of a bulk action. Each part can be `false` or a function of its context that draws another in its place, and `requestConfirm` takes the place of the dialog. `rowActions` default to those of the actions column. The bulk bar and the banner share one line that keeps its height, so a tick moves no row.

`useContextMenuState(api, { offers })` opens no menu and leaves that of the browser where `offers` says that there is nothing to show.
