---
"@bmesh/adapter-rest": minor
"@bmesh/adapter-kit": minor
---

The REST adapter no longer leaves out a part of a query in silence.

- `params` are sent as the new `encodeParams` maps them. Without it, and without a `planRequest` of your own, a query with params is refused with a `validation` error before the request. Before, the server answered without them. To send them as they are: `encodeParams: (params) => params`.
- `search` is sent when `capabilities.search` says that the server searches; `encodeSearch` maps it. Without it the grid sends a search as a filter, as before. `CallbackCapabilitiesInput` of the kit takes `search`.
- `timeoutMs` ends as an error of kind `timeout` with `retryable: true`. Before, it was a `network` error, or an `adapter` error while the body was read.
