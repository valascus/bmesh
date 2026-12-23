---
"@bmesh/adapter-devextreme-datasource-loader": minor
"@bmesh/adapter-kit": minor
"@bmesh/adapter-rest": patch
---

The DevExtreme adapter no longer leaves out a search or `params` in silence. The new `encodeSearch` and `encodeParams` say which fields are added to the load options for them. Without `encodeSearch` the grid sends a search as a filter; without `encodeParams` a query with params is refused before the request.

Its timeout, and that of `createHttpDataSourceLoaderStore`, is an error of kind `timeout` with `retryable: true`. Before, it was `aborted`, which a grid does not show as an error. `network` errors of both adapters have `retryable: true` too.

New in `@bmesh/adapter-kit`: `mapRequestError` and `paramsOf`.
