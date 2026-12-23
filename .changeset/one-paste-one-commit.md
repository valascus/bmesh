---
"@bmesh/core": patch
"@bmesh/editing": patch
---

Pasting many rows into a new item is faster: the items, the shorter list below them and the fields near the screen are drawn together, in one React commit instead of three. A session tells a listener of a field once for a paste or a key, when the value and its error are both there. Items that an app adds one by one in one task are drawn in one commit as well.
