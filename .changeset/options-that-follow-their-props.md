---
"@bmesh/core": patch
"@bmesh/react": minor
---

`useGridApi` and `<BMesh>` take over a new `locale`, `messages`, `pinnedTop`, `pinnedBottom`, `rowClassName`, `rowClassRules` or `rowStyle`, without a request. Before, a later value was ignored. A plain object or array that says the same as before changes nothing; a function counts by its identity. New functions or instances alone are taken over without a publication. What the app set with `api.setLocale` or `api.setMessages` stays until the option changes.
