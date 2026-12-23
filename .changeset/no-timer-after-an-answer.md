---
"@bmesh/adapter-kit": minor
"@bmesh/adapter-rest": patch
"@bmesh/adapter-devextreme-datasource-loader": patch
---

The timer of `timeoutMs` stops when the request is over. Before, it ran on after an answer, and kept a Node process alive until its time was up. With `composeSignals` in an adapter of your own, call the new `releaseSignal(signal)` in a `finally`.
