---
"@bmesh/react": patch
---

The header takes the height of its cells when no column is pinned and no header height is set. It used
to collapse to its border, and the header cells covered the first row.
