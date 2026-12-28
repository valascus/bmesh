---
"@bmesh/react": patch
"@bmesh/themes": patch
---

Right to left in a production build: the header, the pinned rows and the totals scroll with the body again, a closed chevron points to the left, and the line of the pinned columns is on their right side. A minifier such as that of Vite writes a list of languages in place of `:dir(rtl)` when the target has Chrome before 120, which is the default. The styles now go by the nearest `dir` attribute through variables that no minifier changes.
