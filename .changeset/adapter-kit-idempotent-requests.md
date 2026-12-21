---
"@bmesh/adapter-kit": minor
"@bmesh/adapter-server": patch
---

Add optional `idempotent?: boolean` to `GridTransportRequest`. When it is `false`, `createFetchTransport` never retries the request, whatever the retry policy says. A server adapter's `exportJob` marks its POST `idempotent: false`, so a transient failure can no longer queue a duplicate export job.
