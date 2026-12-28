---
"@bmesh/core": patch
"@bmesh/react": patch
"@bmesh/base-ui": patch
---

During a search that the server runs, "select all" takes the loaded rows only, and now says so: the header checkbox has it as its title, a screen reader hears it after the number of rows, and the select-all banner says why it has no button. The words are `grid.selectLoadedOnly`.
