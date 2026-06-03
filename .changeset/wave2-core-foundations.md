---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/base-ui": minor
---

Wave 2 core foundations — the shared `@hbfs-grid/core` Task-0 contracts the leaf packages build on.

- **T0.5** — the adapter-contract suite is now fully capability-gated (every block runs only when the adapter declares the capability; no unconditional `filtering.enabled`/`totalCount` assertions), and a reusable Hono fixture server (`createContractServer`) is exported from `@hbfs-grid/core/testing` exposing both the REST envelope and the DevExtreme `loadOptions` shapes over arbitrary rows. `hono` and `vitest` are declared as optional `peerDependencies` so the `./testing` entry resolves for consumers without affecting runtime-only installs.
- **T0.9** — `GetRowsResponse` splits counts: `totalCount` is always the logical leaf-row count (flat and grouped); new `groupCount` is the capability-gated top-level group count (grouped responses only). The runtime tracks `groupCount` separately to drive grouped scroll extent/pagination while `totalCount` stays the leaf count selection relies on.
- **T0.6** — a typed `HBFSGridMessageKey` union + English `defaultMessages` are exported from core (with a checked-in `en.json` template). `GridApi.setMessages`/`setLocale` re-snapshot in place (no refetch), bump a format epoch, rebuild cached `Intl` instances, and notify mounted cell/row channels imperatively — re-formatting visible cells with **no React re-render** (O(visible cells)). Count-bearing keys accept CLDR variant records (only `other` required) resolved via `Intl.PluralRules`. `@hbfs-grid/react` and `@hbfs-grid/base-ui` now import their fallback strings from core `defaultMessages`.
- **Scroll** — `GridScrollEvent.source` (`'user' | 'api'`) and a projection-aware `scrollToRow` that scrolls to a cached row not currently mounted, mapping through the active synthetic-row projection (correct for flat + detail-rows and grouped views) and only acking the intent once the row mounts.
