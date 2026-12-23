---
"@bmesh/core": patch
"@bmesh/react": patch
"@bmesh/base-ui": patch
"@bmesh/finance": patch
"@bmesh/editing": patch
"@bmesh/multi-grid": patch
"@bmesh/export-excel": patch
"@bmesh/i18n-i18next": patch
"@bmesh/adapter-kit": patch
"@bmesh/adapter-rest": patch
"@bmesh/adapter-devextreme-datasource-loader": patch
"@bmesh/themes": patch
---

The published packages name each other with real version ranges (`^` of the release), as dependencies and as peers, where they had `workspace:*` and `*`. npm can install them, and it warns when an app mixes releases.
