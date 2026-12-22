---
"@bmesh/react": patch
---

Mark top-level `createContext`, `memo` and `Object.assign` calls as pure so bundlers can drop the components a consumer does not import. Component display names are unchanged.
