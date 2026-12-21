---
"@bmesh/adapter-devextreme-datasource-loader": minor
---

Add a pluggable filter dialect hook (operator table and per-node lowering) and `compactLoadFilter`, so wire-specific adapters such as the private `@bmesh/adapter-server` can lower filters fail-closed without forking the generic DevExtreme translator (master plan D-30, R-SRV-06/08).
