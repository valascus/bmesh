# Headless framework-agnostic core with framework shells

The package is split: `@hbfs-grid/core` is a framework-agnostic vanilla-TypeScript package containing state, layout math, the adapter contract, the `InMemoryAdapter`, and the renderer-mode abstraction. `@hbfs-grid/react` is a thin shell of components and hooks (`useSyncExternalStore`-based). MVP only ships the React shell, but the boundary preserves the option to add `@hbfs-grid/svelte`, `@hbfs-grid/vue`, etc., without rewriting.

We picked this over a React-only package because retrofitting headlessness later is essentially a rewrite — every internal call site would assume hooks/refs. The ~20% upfront cost also forces a clean state boundary, which is exactly what a clean adapter contract requires. AG Grid is internally framework-agnostic with thin shells; TanStack Table is headless-only; both validate the pattern.

## Considered Options

- React-only now, extract later — rejected; the refactor would touch every file.
- React-only forever — rejected; finance shops are heterogeneous (React for ops, native/Svelte for trader UIs) and optionality has commercial value even if unused.
