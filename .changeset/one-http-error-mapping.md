---
"@bmesh/adapter-kit": minor
"@bmesh/adapter-rest": minor
"@bmesh/adapter-devextreme-datasource-loader": minor
---

An ended session, a missing right, a refused value and a fault of the server are told apart by every adapter. The REST and DevExtreme adapters reported 401, 403 and 404 as `validation`; they are `auth`, `forbidden` and `not-found` now, with the `status`, and with the `code` and `message` of a body `{ error: { code, message } }`.

There is one mapping. For `mapServerHttpError` and `createFetchTransport` it means: 400, and 422 without such a body, are `validation` instead of `adapter`; 408 and 429 are `network` and `retryable`, so the `retry` option of the transport tries them again. For `mapHttpError`: a 4xx other than 400, 401, 403, 404, 408, 422 and 429 is `adapter` instead of `validation`.
