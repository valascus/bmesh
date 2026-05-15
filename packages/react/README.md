# @bgrid/react

React shell for bgrid. Phase 0 contains only the package skeleton.

## React Compiler Policy

`@bgrid/react` is built and distributed with React Compiler enabled. Source in this package should not use manual memoization APIs (`useMemo`, `useCallback`, `React.memo`, or `memo`). Prefer module-level constants, lazy `useState` initialization, refs, and explicit subscriptions; the published package should contain the compiler-transformed output.
