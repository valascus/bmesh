---
"@bmesh/adapter-kit": minor
---

Add `createLatencyAdapter`: wraps any `Adapter` and delays each `getRows`/`exportRows` call by a seeded `baseMs ± jitterMs`, honouring `AbortSignal` (an abort resolves with an `aborted` error and never reaches the wrapped adapter). Intended for perf fixtures and reproducible latency tests.
