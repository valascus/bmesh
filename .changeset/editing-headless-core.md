---
"@bmesh/editing": minor
"@bmesh/core": minor
---

Add `@bmesh/editing`, the headless core of phase v2-12: `parsePasteGrid` (bounded, locale-aware, never throws: 500 rows, 200 characters per text cell, 1 MiB), per-cell normalisers (`normaliseNumber` exact decimals, `normaliseDate` timezone-free, `normaliseOption`, `normaliseText`), the `decimalPlaces` and `maxLength` validators, and `createDraftStore` (stable ids, `subscribeRow`, `maxDrafts`, one-commit `applyPaste`). `@bmesh/core` gains the `editing.*` catalog messages the package resolves.
