---
"@bmesh/react": patch
"@bmesh/base-ui": patch
"@bmesh/editing": patch
"@bmesh/finance": patch
---

The built entries of `@bmesh/react`, `@bmesh/base-ui`, `@bmesh/editing/react` and `@bmesh/finance` start with `"use client"`, so an app with server components can import them without a wrapper of its own.
