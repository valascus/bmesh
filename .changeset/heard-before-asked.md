---
"@bmesh/core": patch
---

A live change that was heard before a request goes out is applied before it. In the same frame the request went first, and the older count of a `group-update` then took the place of the newer one in its answer.
