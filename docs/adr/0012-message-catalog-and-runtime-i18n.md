# Message catalog + runtime i18n with CLDR plurals

bmesh's i18n is a flat `messages` map plus `Intl.*` value formatting (ADR-0007), already shipped at the options level. This ADR completes it for runtime use: a typed **`BMeshMessageKey` catalog + `defaultMessages`** in `@bmesh/core`, runtime **`GridApi.setMessages` / `setLocale`** that re-snapshot without recreating the grid, a cell-context bugfix, and **CLDR plural** support via variant records resolved with `Intl.PluralRules`. The `@bmesh/i18n-i18next` bridge (Phase 20) sits on top of this contract; core stays i18n-library-agnostic and message values stay serializable strings.

The catalog is the single source of truth shared by `@bmesh/core`, `@bmesh/react`, `@bmesh/base-ui`, and translators. Every later phase that adds user-facing strings registers its keys here (a definition-of-done item), so keys never drift and a translator always has a complete template.

## Contract

- **Catalog:** `@bmesh/core` exports a `BMeshMessageKey` union and a `defaultMessages` English record. `@bmesh/react` and `@bmesh/base-ui` import their fallbacks from it (no inline literals). A checked-in `en.json` doubles as the i18next resource template and a no-orphan-keys completeness fixture (every referenced key exists in `defaultMessages` and vice versa).
- **Runtime setters:** `GridApi.setMessages(messages)` and `setLocale(locale)` return `AdapterResult<void>`, re-snapshot without a refetch, and `setLocale` rebuilds cached `Intl` instances.
- **Invalidation:** `setLocale` / `setMessages` bump an internal format epoch and notify all currently-subscribed cell and row channels (bounded to the mounted pool), so every mounted `DefaultTextCell` and custom `renderCell` re-runs its imperative update. This reuses the existing `(rowId, field)` pub/sub fan-out, needs no React re-render, and is O(visible cells). (The cell context previously hardcoded `locale:"en-US"`/`messages:{}` for custom renderers — fixed to thread `snapshot.locale`/`snapshot.messages`.)
- **Plurals:** message values stay **strings**. Count-bearing keys additionally accept a **CLDR variant record** where only the `other` category is required (all of `zero`/`one`/`two`/`few`/`many` optional; a missing category falls back to `other`), resolved in core via `Intl.PluralRules(locale)`. Core does **not** accept formatter-function values and does **not** ship a MessageFormat engine.

## Considered Options

- **Formatter-function message values** (`(params) => string`) — rejected; non-serializable (breaks the `en.json` template + completeness fixture), violates ADR-0009's pure/deterministic `FormatContext` (the same strings feed ARIA, live announcements, copy-TSV, CSV), and duplicates what the i18next bridge already does.
- **`{one, other}`-only plurals in core** — rejected in favor of the full CLDR category set; `Intl.PluralRules` does the work, so accepting the full set is essentially free correctness for locales like Polish/Russian/Arabic even without the i18next bridge.
- **Hardcode the key list in the i18next bridge** — rejected; the catalog drifts as later phases add strings. The catalog belongs in core.
- **Re-render React on locale change** — rejected; cells update imperatively. A value-channel notification (the format-epoch fan-out) re-runs them without a render.

## Consequences

- The `@bmesh/i18n-i18next` bridge (Phase 20) becomes ~thin: it maps a configured i18next instance to `setMessages`/`setLocale` and may pre-resolve full ICU/plural forms to flat strings, while non-i18next shops still get CLDR plurals from core.
- A live language switch works without recreating `GridApi` (the Phase 20 exit criterion).
- The cross-package fallback refactor (react + base-ui importing from the catalog) is a one-time cost that prevents key drift across Phases 11–15.

## Note, 2026-12-28: the options follow their props

`useGridApi` hands a new `locale` or `messages` to the setters, when the prop says something else than it did: by content, so that an object written inline is no new one. The setter keeps its quiet repaint of the cells; one publication follows, so that the header, the toolbar and the footer say the new words too. A value that the app set with `setLocale` or `setMessages` stays until the prop changes.
