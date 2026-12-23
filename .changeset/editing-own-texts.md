---
"@bmesh/editing": patch
"@bmesh/core": patch
---

A page that edits cells or creates items bundles the texts of that mode only, not the whole message catalog: 2.4 KB less gzip for cells, 1.7 KB less for new items. `@bmesh/core` exports the parts as `fieldMessages`, `cellEditingMessages` and `draftMessages`; `defaultMessages` has all of them as before.
