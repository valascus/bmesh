---
"@hbfs-grid/i18n-i18next": minor
---

Add the i18next bridge: `bindGridToI18next(api, i18n, opts)` resolves every `@hbfs-grid/core` message key through an i18next instance, pushes the flat strings via `GridApi.setMessages`, maps `i18n.language` to a BCP-47 locale via `GridApi.setLocale`, and re-syncs on `languageChanged` (returning a dispose function that detaches the listener). Options: `namespace`, `keyPrefix`, `syncLocale`, and a custom `mapLanguageToLocale`. Also exports the standalone `mapLanguageToLocale` helper (bare language to default-region tag; already-regioned tags pass through). i18next stays a peer dependency of this package only.
