---
"@bmesh/react": minor
---

`useUrlState`: the URL says the whole of what the hook writes.

- Back takes away a filter or a grouping that the older entry does not have. Before, it stayed. A URL without the entry gives what the grid started with; before, it changed nothing. A URL of another page (its path, or the path of a router in the hash) without the entry still changes nothing. After Back the hook writes nothing by itself, so Forward stays.
- `history.state` is kept. Before, it became `null`, and a router lost its data.
- The rest of the hash is kept as it is written. The hook works beside a router that keeps the page in the hash: `#/items?tab=1&grid=…`.
- A change that is not written yet is no longer lost when another part of the URL changes.
