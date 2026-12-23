---
"@bmesh/editing": patch
---

While a saved row stays in its place, a server that fails is not asked again and again: a page that failed waits for `retry()`. A saved row also stays when the list is read because another row got its real id, and a row that gets another id while it is edited, saved or held is in the list once; its open editor stays. A second edit session on the same grid no longer reads the list at its first save.
