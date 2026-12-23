---
"@bmesh/adapter-kit": minor
"@bmesh/core": patch
---

`createFetchTransport` follows the `Retry-After` of a server, in seconds or as a date: it waits at least that long before it repeats a request. Above the new `retry.maxRetryAfterMs` (default 60000) it does not repeat it, and the error says how long the server asks to wait. The header is read from the `headers` of what `execute` throws. `GridError` has the time as `retryAfterMs`.
