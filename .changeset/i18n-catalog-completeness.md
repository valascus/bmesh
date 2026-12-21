---
"@bmesh/core": patch
"@bmesh/react": patch
"@bmesh/base-ui": patch
"@bmesh/finance": patch
"@bmesh/editing": patch
---

Route the remaining hard-coded English (group rows, header cell, row actions, body states, footer, bulk toolbar, selection banner, confirm dialog, export menu, column filter, finance cell accessible names, draft limit) through the message catalog with CLDR plurals and the grid locale. Adds `formatMessage` (core) and `useGridMessages` (react).
