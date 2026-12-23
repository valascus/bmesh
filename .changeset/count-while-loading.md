---
"@bmesh/core": patch
---

The total of a flat list no longer stays off by one or more when rows are inserted or deleted while its query loads. During a stream of changes the count is asked for once, when the stream has been quiet for a second.
