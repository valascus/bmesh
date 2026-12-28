---
title: Lifecycle
summary: Grid status, start, stop, destroy and in-place adapter swaps.
group: internals
order: 31
---

Constructing a grid has no side effects (INV-2): nothing is fetched until `start()`. Pass
`enabled: false` to `createGrid` for this behaviour. `useGridApi` always constructs without
starting and starts the grid in a layout effect, so StrictMode double mounts are safe.

## Status

`api.status` is a `GridLifecycleStatus`.

| status      | meaning                                                                      |
| ----------- | ---------------------------------------------------------------------------- |
| `created`   | constructed; state setters work, nothing is fetched                          |
| `running`   | started; requests, live subscription and timers are allowed                  |
| `stopped`   | like `created` after a `start()`; state and cache are kept                   |
| `destroyed` | terminal; every method returns `err({ kind: "lifecycle" })` and never throws |

## LifecycleApi

`LifecycleApi` is the part of `GridApi` that drives the status.

```ts
import { createGrid } from "@bmesh/core";

const api = createGrid({ adapter, getRowId, enabled: false });
api.start(); // created | stopped -> running, idempotent
api.stop(); // running -> stopped, aborts in-flight requests, keeps state and cache
api.setAdapter(nextAdapter); // in-place swap, see below
api.setAdapter(nextAdapter, columns); // with other column overlays, in one step
api.destroy(); // any -> destroyed, idempotent
```

`setAdapter(adapter)` aborts in-flight requests, clears the cache and the selection, keeps column
and view state and expansion, scrolls to the top and issues one fetch when running. A sort, filter, group, sum,
search, or slot of the user (`user`, `quick:*`) that the new adapter cannot have is left out of that one request, and
`events.warning` names it; `sortChange`, `groupByChange` and `aggregationsChange` tell of what is gone, with the `source`
`"state"`. `params` and the other slots, such as `scope`, are restrictions of the app: when the new adapter cannot have
one, `setAdapter` returns a `validation` error and the grid stays as it was. So it does for columns that do not fit the new
schema and for computed columns that the adapter cannot have. When the user hid every column that is left, the first one shows. Do not create the adapter during render: the `adapter-churn`
dev warning (see [Diagnostics](/bmesh/diagnostics/)) fires on repeated swaps.

An adapter with another schema often needs other columns: neither list fits the other adapter. `setAdapter(adapter,
columns)` takes both in one step, and changes neither when they do not fit. `useGridApi` does this when `adapter` and
`columns` change in the same render. There the new adapter comes in also when its columns do not fit, so that the rows of
the old one never stay: the grid keeps the columns that it had, or takes those of the adapter alone when they do not fit
either, and the console says in development what was left out.

## Options of a grid

`createGrid` takes `CreateGridOptions`; `useGridApi` takes the same and more. `adapter` and `getRowId` are
required. The ones that an app sets most:

| Option                            | What it does                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------ |
| `columns`                         | Column overlays: how columns look and behave.                                        |
| `initialState`                    | A state to start with, or a part of one. What does not fit is left out.              |
| `enabled`                         | `false`: nothing is fetched until `start()`. `createGrid` starts at once without it. |
| `locale`, `messages`              | See [Internationalization](../i18n/).                                                |
| `rowHeight`                       | The height of a row in px.                                                           |
| `prefetchRows`, `overscanRows`    | Rows read ahead (50), and rows drawn above and below the visible ones (10).          |
| `scrollOnQueryChange`             | After another sort, filter or grouping: `"top"` (default) or `"keep"`.               |
| `filterDebounceMs`                | How long typed filters wait (150 ms).                                                |
| `clock`                           | What `now()` of a format returns, for tests or another time zone.                    |
| `initialRange`, `initialViewport` | The first range that is asked for, and a first size (`ViewportState`).               |
| `scheduler`                       | The timers of the grid (`Scheduler`: `scheduleFrame`, `scheduleAfter`, `now`).       |

`createDefaultScheduler()` makes the one that a grid uses without the option. A test can pass its own, so that
it decides when timers run.

```ts
import { createDefaultScheduler, createGrid } from "@bmesh/core";

const grid = createGrid({ adapter, getRowId, scheduler: createDefaultScheduler() });
grid.destroy();
```

## Options that change later

`useGridApi` and `<BMesh>` take each option in one of three ways:

- `gridKey` makes another grid.
- These follow their value, and none of them reads rows by itself (`adapter` and `enabled` do what they say
  above): `adapter`, `enabled`, `columns`, `columnGroups`, `locale`, `messages`, `pinnedTop`, `pinnedBottom`, `rowClassName`,
  `rowClassRules`, `rowStyle`, `density`, `look`, `interaction`, `selectionPolicy`, `clock`, `announcer`,
  `getTestId`, `portalContainer`, the mode of `live` and what `totals` sums.
- All others are read once per `gridKey`, `initialState`, `getRowId` and the parts such as `childRows` among
  them. In development the console says which one changed and was ignored. A part is told by its being there
  and by the plain values that it holds, so one made inline says nothing.

## Machine and errors

[`@bmesh/core/internal`](../internal/) has the pieces, without a promise. `createLifecycleMachine()` returns the pure `LifecycleMachine` behind the status (`start`, `stop`,
`destroy`, `isRunning`, `isDestroyed`; each transition returns whether it happened).
`lifecycleError(status, operation)` builds the `lifecycle` `GridError` an api method returns when
the grid is not running.

```ts
import { createLifecycleMachine, lifecycleError } from "@bmesh/core/internal";

const machine = createLifecycleMachine();
machine.start(); // true
machine.start(); // false: already running
const error = lifecycleError("stopped", "getRows"); // "getRows: Grid is not running ..."
```

## gridKey

`useGridApi({ gridKey })` is the only option whose change destroys and recreates the grid; it is
carried by the `created` `LifecycleDiagnostic`. Without it there is one grid per mount. `enabled`
maps to `start()`/`stop()` and an `adapter` identity change maps to `setAdapter`, with the `columns` of that render.

```tsx
import { useGridApi } from "@bmesh/react";

const api = useGridApi({ gridKey: `orders:${tenantId}`, adapter, getRowId });
```
