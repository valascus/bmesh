---
"@bmesh/react": patch
---

Development checks read `process.env.NODE_ENV` instead of `import.meta.env.DEV`, which only Vite defines:
in an app built with another bundler that read threw. The package no longer declares a global
`ImportMeta` type.
