---
"@bmesh/core": minor
"@bmesh/react": minor
---

One rule for a feature that is off. A method that changes something returns an `err` result that names the option and `useGridApi` or `createGrid`; a method that reads returns `undefined` or nothing; nothing throws, and no method or event is absent.

- `getViewState()` and `getDefaultViewState()` give `undefined` without the `viewState` option; before, they threw. They are typed `ViewState | undefined`, as `viewState` and `defaultViewState` of `useViewState` are: a grid with the option writes `api.getViewState()!`.
- `selectRows`, `deselectRows`, `clearSelection`, `setCellRanges`, `highlight`, `markStale` and `releaseKeepOnTop` return an `AdapterResult`. Code that ignores it behaves as before. An arrow function that returns one of them where `void` is required, such as the callback of `useEffect`, needs braces.
- `keepOnTop`, `releaseKeepOnTop`, `getKeepOnTopIds`, `copyCells`, `events.rowRemoved` and `events.viewApplied` are there on every grid. Test the result, not whether the method exists.
- `highlight` with `ttlMs` on a grid without the `live` option still sets the class, and now says that it will stay.
