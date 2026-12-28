---
"@bmesh/core": patch
---

A request that waited in a shared scheduler while rows came or went is not sent again when it has the change already: with offset pages its answer is taken as it is, and the count is not read once more.
