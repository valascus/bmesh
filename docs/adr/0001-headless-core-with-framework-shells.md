# Headless framework-agnostic core with framework shells

The package is split: `@bmesh/core` is a framework-agnostic vanilla-TypeScript package containing state, layout math, the adapter contract, the `InMemoryAdapter`, and the renderer-mode abstraction. `@bmesh/react` is a thin shell of components and hooks (`useSyncExternalStore`-based). MVP only ships the React shell, but the boundary preserves the option to add `@bmesh/svelte`, `@bmesh/vue`, etc., without rewriting.

We picked this over a React-only package because retrofitting headlessness later is essentially a rewrite — every internal call site would assume hooks/refs. The ~20% upfront cost also forces a clean state boundary, which is exactly what a clean adapter contract requires. AG Grid is internally framework-agnostic with thin shells; TanStack Table is headless-only; both validate the pattern.

## Considered Options

- React-only now, extract later — rejected; the refactor would touch every file.
- React-only forever — rejected; finance shops are heterogeneous (React for ops, native/Svelte for trader UIs) and optionality has commercial value even if unused.

## Note, 2026-12-28: a root for apps, an entry for our own packages

- The root of `@bmesh/core` holds what an app or the author of an adapter uses. Engine parts, and what only the packages of this repo need, are in `@bmesh/core/internal`. That entry promises nothing. A shell for another framework starts there.
- A name that a docs page shows to apps, or that a public type names, stays in the root. In doubt it stays: 250 names were an aim, 457 are left of 536.
- `GridApi` names no member with an underscore. `InternalGridApi` does, for the same object. `@bmesh/react`, `@bmesh/base-ui` and `@bmesh/editing` look behind the public type in one file each, `src/internal-api.ts`.
- Both entries are built together and share their modules, because hosts are kept in a `WeakMap` by grid. The install test fails when a module is in two built files.
- `docs/public-names` lists the names of every entry (`bun run api:names`), and a unit test compares it.
