---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
---

Add state persistence + URL sync: a base64url Date/bigint state codec
(`serializeState`/`deserializeState`), field projection, `getDefaultState`,
`stateEquals`, a `sensitive` column flag, a `state-url-restore-failed` warning,
and the `useUrlState` React hook (debounced hash write, popstate/hashchange
re-apply with loop suppression, per-grid namespace, typed failure recovery, and
a DEV sensitive-filter warning).
