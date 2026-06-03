# State persistence & URL sync

hbfs-grid serializes grid state to a compact, URL-safe string and can keep it in the
page URL hash so a view is shareable and survives reloads. The codec lives in
`@hbfs-grid/core`; the `useUrlState` hook lives in `@hbfs-grid/react` and has no visual
output — it is pure URL plumbing.

## Codec

`serializeState(state, opts?)` returns a **base64url** string (uses `-` and `_`,
no `=` padding) so it is safe to drop straight into a URL hash. The codec wraps a
JSON envelope that round-trips `Date` and `bigint` values without losing their
types. `deserializeState(serialized)` returns an `AdapterResult` — it never throws.
A malformed, oversized, wrong-version, or non-JSON payload returns a typed
`validation` failure. `deserializeState` accepts both base64url and standard
base64 input.

```ts
import { serializeState, deserializeState } from "@hbfs-grid/core";

const hash = serializeState(api.getState());
const restored = deserializeState(hash);
if (restored.ok) {
  api.applyState(restored.value, { partial: true, onUnknownRef: "drop" });
}
```

### Field projection

By default `serializeState` persists the view subset and **excludes `selection`
and `expandedDetail`** (transient per-user state). Override with `include` /
`exclude`:

```ts
// Only persist the sort, filter, and column layout.
serializeState(api.getState(), { include: ["sort", "filter", "columns"] });
// Persist the default subset but also drop the column filters.
serializeState(api.getState(), { exclude: ["columnFilters"] });
```

`exclude` is applied after `include`.

## Helpers

- `getDefaultState(columns)` — a full default `GridState` (schema column order,
  every other field empty). Pure.
- `stateEquals(a, b)` — structural equality (Date/bigint aware), used internally
  to avoid redundant URL writes.

## React: `useUrlState`

`useUrlState(api, opts?)` is pure plumbing with no visual output. It reads the
hash on mount, subscribes to state changes and writes them back debounced
(default 300 ms, `history.replaceState`), and re-applies on `popstate` /
`hashchange`. The write path is suppressed during a hash-driven apply, so there
is no feedback loop.

```ts
useUrlState(api, { namespace: "demo", history: "push", debounceMs: 200 });
```

- `namespace` (default `"grid"`) keeps two grids on one page from colliding —
  each owns its own key in the shared hash.
- `history` (default `"replace"`) — set to `"push"` to add a back/forward entry
  per change.
- A malformed hash is dropped from the URL and a single `state-url-restore-failed`
  `GridWarningEvent` is emitted (reason: `oversize | version | decode | parse | apply`).
- **Security:** mark a column `sensitive: true` to get a one-time DEV
  `console.warn` when its filter value would be written to the URL. v1 does not
  redact — do not persist secrets to the URL.

The hash restore calls `api.applyState(patch, { partial: true, onUnknownRef: "drop" })`,
so unknown presentation refs (e.g. a saved column id that no longer exists) are
dropped rather than throwing.

## Deferred (v2)

Saved / named view catalogs and server-side persistence are out of scope for v1.
