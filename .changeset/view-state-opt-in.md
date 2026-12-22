---
"@bmesh/core": minor
"@bmesh/react": minor
---

Views are an opt-in part of the grid. **Apps that read or apply views have to pass the option:**

```ts
// before
useGridApi({ adapter, getRowId, initialViewState: saved });
// after
import { viewState } from "@bmesh/core";
useGridApi({ adapter, getRowId, viewState: viewState({ initial: saved }) });
```

`createGrid` takes the same option, and applies `initial` before the first request. Without the option `getViewState`, `getDefaultViewState`, `subscribeViewState` and `useViewState` throw a `GridConfigError`, and `applyViewState` and `resetViewState` return an error, in production too: an app never gets an empty view that it could save over a real one. A view that is rejected at the start, or names columns that do not exist, is reported on the console in production too. A grid without views is 2.5 KB (gzip) smaller. `initialViewState` is gone.
