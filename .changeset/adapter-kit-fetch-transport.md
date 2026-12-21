---
"@bmesh/adapter-kit": minor
---

Add `createFetchTransport` (the `GridTransport` implementation): per-request timeout (`timeout`, distinct from caller `aborted`), exponential-backoff retry that is abortable and never retries a caller abort, pluggable `normalizeError` with a server/ABP default mapping (401 `auth`, 403 `forbidden`, 404 `not-found`, 422 ABP body `validation` with `code`, other 4xx `adapter`, 5xx/network retryable `network`), and `onFailure` telemetry. Also exports `mapServerHttpError`.
