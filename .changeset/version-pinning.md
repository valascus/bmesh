---
"@bmesh/adapter-kit": minor
"@bmesh/react": minor
---

Data-version pinning: `createVersionPinnedAdapter` pins every request of one read to the version of its first response and reports a refused version as `stale`; `useVersionPinning(api, adapter)` exposes `stale`, `version` and `reload()` (unpin + refetch).
