# Actions, context menu, and bulk toolbar

Row actions, the confirm dialog, context menus, locked rows and the bulk toolbar are described on the
[Actions and context menu](../../apps/docs/src/content/docs/actions-context-menu.md) page of the docs site.

### Inline-vs-kebab layout (`actionsDisplayMax`)

The grid renders up to `actionsDisplayMax` inline buttons (default **2**); beyond that it
collapses to a neutral kebab disclosure. Override the threshold through the `BMesh`
`actionsDisplayMax` slot prop. Pure `resolveRowActionState` / `resolveBulkActionState`
helpers in `@bmesh/core` decide visibility and enablement.
