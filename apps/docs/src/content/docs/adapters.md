---
title: Adapters
summary: The Adapter contract, the adapter kit, and the shipped REST/DevExtreme adapters.
group: features
order: 16
---

Adapters (the `Adapter` contract, `@bmesh/adapter-kit`, `@bmesh/adapter-rest`, and
`@bmesh/adapter-devextreme-datasource-loader`) are documented in Phases 16-17. This section is
filled in by those phases' docs DoD.

## Simulating server latency

`createLatencyAdapter(inner, { seed, baseMs, jitterMs })` from `@bmesh/adapter-kit` wraps any
`Adapter` and delays each `getRows` and `exportRows` call by a seeded `baseMs ± jitterMs`. An
`AbortSignal` that fires before or during the delay resolves with an `aborted` error and the wrapped
adapter is never called. The result is a `LatencyAdapter` (configured with `LatencyAdapterOptions`)
that also reports `calls`, `aborted` and `delays`. It exists for perf fixtures and reproducible
latency tests, not for production use.

```ts
import { createLatencyAdapter } from "@bmesh/adapter-kit";

const adapter = createLatencyAdapter(inner, { seed: 20261221, baseMs: 120, jitterMs: 40 });
```
