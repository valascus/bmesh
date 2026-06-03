# Phase 3 — React Shell, Base Rendering

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

## Goal

Ship the first visible browser grid. `<HBFSGrid adapter={…} columns={…} />` (or `<HBFSGrid api={useGridApi(…)} />`) renders flat rows in a vertical + horizontal virtualized viewport with sticky header, read-only left/right pinned columns, default text cells, and overlay/registry-driven cell renderers. Live cell updates apply via imperative DOM mutation without React diffing. ARIA Phase 3 minimum (role grid/row/columnheader/gridcell, aria-rowcount/colcount/rowindex/colindex/sort/busy, minimal aria-live status region) ships. Loading/refreshing/error/empty UX uses slot props with structural-only defaults. The examples app demos 100 000 in-memory rows with a "patch random cell" button; Playwright CI asserts bounded DOM count, `scrollToRow` correctness, single-cell-patch isolation, sticky pinned columns, and an axe smoke pass.

Full keyboard map, column resize/reorder/pin UI, conditional formatting, grouping, detail rows, filtering chips, themes, and finance cell renderers are explicitly out of scope (Phases 4–18 cover them).

## Architecture

- ADR-0001: keep the React shell thin; consume `@hbfs-grid/core` only through `GridApi` + `getSnapshot`/`subscribe` rather than reaching into internals.
- ADR-0004: `FixedHeightDomRenderer` is the only renderer mode. Aggressive row recycling: a fixed-size pool of `<div role="row">` elements gets reused across scroll; cells receive new `textContent` rather than being unmounted. Measured-height (`Detail Rows`) and canvas rendering land in later phases through the same `Renderer` seam.
- ADR-0005: structural CSS only. `@hbfs-grid/react` ships `styles.css` containing positioning, scroll-container overflow, sticky behaviour, grid layout — **zero colors, borders, fonts, paddings beyond what's structurally required**. Visual themes are Phase 6 in `@hbfs-grid/themes`.
- ADR-0006: the shell forwards DOM events to the core via `gridApi._notifyRowClick` / `_notifyRowFocus`; reads `pendingScrollRequest` / `pendingFocusRequest` from the snapshot and fulfils them with `Element.scrollIntoView` / `focus()`; calls `_ackScrollRequest(id)` / `_ackFocusRequest(id)` to clear the intent.
- ADR-0009: introduce `ReactColumnOverlay<TRow>` extending the core's `ColumnOverlay<TRow>` with `renderCell`. `<HBFSGrid>` accepts a `customRenderers` prop registry keyed by `subtype`. Render precedence per cell: **overlay `renderCell` → registered `customRenderers[subtype]` → default text cell using `formatValue`**. Default text cells subscribe to per-cell patches via the renderer's imperative DOM mutator (no React diffing). Overlay `renderCell` and registry components re-render through React; registry components may call `useCellValue(rowId, columnId)` for fine-grained per-cell subscription.
- Cell-update ordering: `gridApi`'s patch queue updates the row cache **before** notifying cell subscribers (Phase 2 Task 20). The renderer's imperative DOM mutator therefore reads a consistent value via `gridApi.getCellValue(rowId, columnId)` regardless of whether React re-renders the row at the same time.

## Tech Stack

- Package: `packages/react`
- App: `apps/examples` (Vite dev server, Playwright target)
- React: `react@^19` (peer dep already declared in `@hbfs-grid/react/package.json`)
- Component tests: Vitest + `@testing-library/react` under `happy-dom` (the `vitest.config.ts` `environmentMatchGlobs` for `packages/react/**/*.test.tsx` is already in place; we add the missing `*.test.tsx` glob to `test.include`).
- Browser tests: Playwright (existing config) + `@axe-core/playwright` for the a11y smoke.
- Build: `tsdown` already targets `packages/react/src/index.ts`. Phase 3 wires React Compiler into the `@hbfs-grid/react` library build and adds a `styles.css` asset that ships verbatim into `packages/react/dist/styles.css`.

## React Compiler Policy

`@hbfs-grid/react` is a React Compiler-first package. We distribute compiler-transformed output, so the React package source must not use manual memoization APIs:

- No `useMemo`.
- No `useCallback`.
- No `React.memo` / `memo`.

Stability must come from module-level constants, lazy `useState` initialization, refs, explicit subscriptions, and the compiler output. If a future task believes manual memoization is required, that is an architecture decision and must update an ADR or this plan before implementation. Phase 3's final review includes a source scan for these forbidden APIs.

## Required Sub-Skill

If the superpowers workflow is available, use `executing-plans` (or `subagent-driven-development` for fresh-context per task). If it is not available, execute the steps directly while preserving TDD and commit discipline.

## Required Reading

- `CONTEXT.md`
- `docs/adr/0001-headless-core-with-framework-shells.md`
- `docs/adr/0004-renderer-mode-abstraction.md`
- `docs/adr/0005-structural-css-with-separate-themes-package.md`
- `docs/adr/0006-multi-grid-coordination-via-external-package.md`
- `docs/adr/0009-cell-display-pipeline-format-value-and-render-cell.md`
- `docs/plans/2026-05-15-phase-02-core-grid-runtime.md` (especially the GridApi end-state surface and the cell-level patch path discussion)

## Public API Scope

Add to `@hbfs-grid/react`'s public surface (from `src/index.ts`):

- Component: `<HBFSGrid<TRow>>` (XOR-typed props, see Type Design)
- Hooks: `useGridApi<TRow>(options)`, `useCellValue(rowId, columnId)`
- Types: `HBFSGridProps<TRow>`, `HBFSGridSlots<TRow>`, `ReactColumnOverlay<TRow>`, `CellRendererProps<TRow>`, `RenderContext<TRow>`, `CustomRendererRegistry<TRow>`
- CSS asset (separate import): `@hbfs-grid/react/styles.css`

No exports leak from internal modules (renderer plumbing, intl cache, default slot components).

## File Layout

```text
packages/react/src/
├── index.ts                                  # public exports
├── styles.css                                # structural CSS (zero visual opinions)
├── types/
│   ├── react-column-overlay.ts               # ReactColumnOverlay, CellRendererProps, CustomRendererRegistry
│   └── hbfs-grid-props.ts                        # HBFSGridProps XOR, HBFSGridSlots, RenderContext
├── hooks/
│   ├── use-grid-api.ts                       # useGridApi (identity-driven recreate + destroy)
│   ├── use-cell-value.ts                     # useCellValue (subscribeCell + getCellValue)
│   └── use-grid-snapshot.ts                  # useSyncExternalStore wrapper around gridApi
├── format/
│   └── default-format-value.ts               # per-type Intl-cached default formatters
├── components/
│   ├── hbfs-grid.tsx                             # <HBFSGrid> wrapper (inline ↔ controlled)
│   ├── grid-view.tsx                         # internal layout shell (header + viewport + panes + slots)
│   ├── header.tsx                            # sticky header row
│   ├── viewport.tsx                          # scroll container + setViewport plumbing
│   ├── row-pool.tsx                          # fixed-height row recycling
│   ├── cell.tsx                              # cell-render dispatcher (overlay → registry → default)
│   ├── default-text-cell.tsx                 # imperative DOM mutator cell
│   ├── pinned-column-pane.tsx                # left/right sticky panes
│   └── slots.tsx                             # default LoadingSkeleton/ErrorBanner/EmptyState
├── aria/
│   └── aria-attrs.ts                         # role/aria-* helpers + computeAriaRowIndex
└── intent/
    └── pending-intents.ts                    # fulfil pendingScrollRequest / pendingFocusRequest
```

External workspace changes:

- `apps/examples/package.json`: add `react`, `react-dom`, `@hbfs-grid/react`, `@hbfs-grid/core`, `@vitejs/plugin-react` deps. Switch `main.ts` to `main.tsx`.
- `apps/examples/vite.config.ts`: register `@vitejs/plugin-react` with `babel-plugin-react-compiler` enabled.
- `apps/examples/index.html`: point script tag to `/src/main.tsx`.
- `vitest.config.ts`: extend `test.include` to `["packages/**/*.test.ts", "packages/**/*.test.tsx"]`.
- Root `package.json`: add `@testing-library/react`, `@testing-library/dom`, `@axe-core/playwright`, and `babel-plugin-react-compiler` to devDeps.
- `tsdown.config.ts`: apply the React Compiler transform to `packages/react/src/**` so published `packages/react/dist/**` is compiled. If the active `tsdown` plugin surface cannot run the Babel plugin directly, add an explicit package build step that transforms the emitted JS before publishing. `bun run build` must fail if the compiler transform is not wired.
- `packages/react/package.json`: drop `sideEffects: false`; declare CSS asset is side-effectful (`sideEffects: ["./dist/styles.css"]`); add `./styles.css` subpath to `exports`; update `build` script to copy `src/styles.css` to `dist/styles.css` and produce React Compiler-transformed JS.

## Type Design

### `ReactColumnOverlay`

```ts
import type { ColumnOverlay, NormalizedColumn, FormatContext } from "@hbfs-grid/core";
import type { ReactNode } from "react";

export interface CellRendererProps<TRow> {
  value: unknown;
  row: TRow;
  rowId: string;
  column: NormalizedColumn<TRow>;
  ctx: RenderContext<TRow>;
}

export interface ReactColumnOverlay<TRow> extends ColumnOverlay<TRow> {
  /** React-specific cell renderer. Falls back to the registry, then to the default text cell. */
  renderCell?: (props: CellRendererProps<TRow>) => ReactNode;
}

export type CustomRendererRegistry<TRow> = Readonly<
  Record<string, (props: CellRendererProps<TRow>) => ReactNode>
>;
```

### `RenderContext`

```ts
import type { GridApi } from "@hbfs-grid/core";

export interface RenderContext<TRow> extends FormatContext {
  gridApi: GridApi<TRow>;
  isFocused: boolean;
  isSelected: boolean;
  isInRangeSelection: boolean;
}
```

### `HBFSGridProps`

```ts
import type { Adapter, GridApi, GridError, GridState } from "@hbfs-grid/core";
import type { ReactNode } from "react";

export interface HBFSGridSlots<TRow> {
  renderLoading?: () => ReactNode;
  renderError?: (error: GridError) => ReactNode;
  renderEmpty?: () => ReactNode;
}

interface HBFSGridControlledProps<TRow> extends HBFSGridSlots<TRow> {
  api: GridApi<TRow>;
  customRenderers?: CustomRendererRegistry<TRow>;
  /** Horizontal virtualization prefetch margin (cells beyond the visible window). Default 3. */
  prefetchColumns?: number;
  // Inline-mode fields are forbidden in controlled mode.
  adapter?: never;
  columns?: never;
  initialState?: never;
  getRowId?: never;
}

interface HBFSGridInlineProps<TRow> extends HBFSGridSlots<TRow> {
  adapter: Adapter<TRow>;
  getRowId: (row: TRow) => string;
  columns?: readonly ReactColumnOverlay<TRow>[];
  initialState?: GridState<TRow>;
  customRenderers?: CustomRendererRegistry<TRow>;
  /** Horizontal virtualization prefetch margin (cells beyond the visible window). Default 3. */
  prefetchColumns?: number;
  api?: never;
}

export type HBFSGridProps<TRow> = HBFSGridControlledProps<TRow> | HBFSGridInlineProps<TRow>;
```

### `useCellValue`

```ts
/**
 * Subscribes the calling component to per-cell patch notifications and returns the current cell value.
 * Wraps `gridApi.subscribeCell` + `gridApi.getCellValue` via React's `useSyncExternalStore`.
 * Re-renders only when the value at (rowId, columnId) changes.
 */
export const useCellValue: <TRow>(rowId: string, columnId: string) => unknown;
```

### `useGridApi`

```ts
export interface UseGridApiOptions<TRow> {
  adapter: Adapter<TRow>;
  getRowId: (row: TRow) => string;
  columns?: readonly ReactColumnOverlay<TRow>[];
  initialState?: GridState<TRow>;
  // (other `CreateGridOptions` fields are forwarded verbatim, except scheduler — useGridApi uses the default)
}

export const useGridApi: <TRow>(options: UseGridApiOptions<TRow>) => GridApi<TRow>;
```

Identity-driven recreation rule: `useGridApi` recreates the `GridApi` (calling `destroy()` on the previous one) when **any of** `adapter`, `getRowId`, `columns`, or `initialState` change identity. Other option changes are silently ignored after construction (consumers wanting dynamic mutations call the granular `gridApi.set*` methods).

## Implementation Plan

Each task is TDD: write the failing test, run it red, implement the minimal pass, run it green, commit. Every task ends with a `git commit`. Component tests live beside the source as `*.test.tsx` in `packages/react/src/**`.

### Task 1: Vite React stack in `apps/examples`

**Files:**

- Modify: `apps/examples/package.json`
- Create: `apps/examples/vite.config.ts`
- Rename: `apps/examples/src/main.ts` → `apps/examples/src/main.tsx`
- Modify: `apps/examples/index.html`
- Modify: `apps/examples/tsconfig.json`

- [ ] **Step 1: Update `apps/examples/package.json`**

Add dependencies:

```json
{
  "dependencies": {
    "@hbfs-grid/core": "workspace:*",
    "@hbfs-grid/react": "workspace:*",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.0.0",
    "babel-plugin-react-compiler": "^19.0.0",
    "vite": "^7.0.0"
  }
}
```

- [ ] **Step 2: Create `apps/examples/vite.config.ts`**

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [
    react({
      babel: { plugins: [["babel-plugin-react-compiler", {}]] },
    }),
  ],
  server: { port: 48317, host: "127.0.0.1" },
});
```

- [ ] **Step 3: Rename `src/main.ts` → `src/main.tsx`** and replace its contents

```tsx
import { createRoot } from "react-dom/client";

const container = document.getElementById("app");
if (!container) throw new Error("#app not found");
createRoot(container).render(<main>hbfs-grid examples</main>);
```

- [ ] **Step 4: Point `index.html` at the renamed entry**

Edit the script tag:

```html
<script type="module" src="/src/main.tsx"></script>
```

- [ ] **Step 5: Update `apps/examples/tsconfig.json`** to include `react-jsx`. The base config already sets `jsx: "react-jsx"`, so just verify the include list reaches `.tsx`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "composite": true,
    "noEmit": true,
    "types": ["vite/client"]
  },
  "include": ["src", "tests"]
}
```

(No changes if already correct — keep this step as a verification.)

- [ ] **Step 6: Run lint, typecheck, and the existing Playwright smoke**

```sh
bun install
bun run lint
bun run typecheck
bun run test:browser
```

Expected: the smoke test still passes — it asserts `"hbfs-grid examples"` is visible, which the new `<main>` element renders identically.

- [ ] **Step 7: Commit**

```sh
git add apps/examples package.json bun.lock
git commit -m "chore(examples): switch examples app to vite+react"
```

### Task 2: React Testing Library + tsx Vitest include

**Files:**

- Modify: `package.json` (root)
- Modify: `vitest.config.ts`

- [ ] **Step 1: Add devDeps to root `package.json`**

```json
{
  "devDependencies": {
    "@testing-library/react": "^16.0.0",
    "@testing-library/dom": "^10.0.0",
    "@axe-core/playwright": "^4.0.0",
    "babel-plugin-react-compiler": "^19.0.0"
  }
}
```

- [ ] **Step 2: Extend `vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/**/*.test.ts", "packages/**/*.test.tsx"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
    },
    environmentMatchGlobs: [["packages/react/**/*.test.tsx", "happy-dom"]],
  },
});
```

- [ ] **Step 3: Smoke test the new env**

Create `packages/react/src/index.test.tsx` (temporary smoke; gets replaced/expanded by later tasks):

```tsx
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";

describe("@hbfs-grid/react test harness", () => {
  it("renders an element via testing-library", () => {
    const { getByText } = render(<div>hello</div>);
    expect(getByText("hello")).toBeTruthy();
  });
});
```

- [ ] **Step 4: Run tests**

```sh
bun run test
```

Expected: the new smoke passes under happy-dom; existing core/.test.ts tests stay green under node.

- [ ] **Step 5: Commit**

```sh
git add package.json vitest.config.ts packages/react/src/index.test.tsx bun.lock
git commit -m "test: enable react testing library + tsx vitest include"
```

### Task 3: `@hbfs-grid/react` package config (CSS export, sideEffects, React Compiler)

**Files:**

- Modify: `packages/react/package.json`
- Modify: `tsdown.config.ts`

- [ ] **Step 1: Replace `sideEffects: false` and add the `./styles.css` subpath**

```json
{
  "name": "@hbfs-grid/react",
  "version": "0.0.0",
  "files": [
    "dist",
    "README.md"
  ],
  "type": "module",
  "sideEffects": ["./dist/styles.css"],
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    },
    "./styles.css": "./dist/styles.css"
  },
  "scripts": {
    "build": "tsdown src/index.ts --format esm --platform neutral --dts --clean --out-dir dist --sourcemap && cp src/styles.css dist/styles.css"
  },
  "peerDependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "dependencies": {
    "@hbfs-grid/core": "workspace:*"
  }
}
```

- [ ] **Step 2: Wire React Compiler into the package build**

Update the root `tsdown.config.ts` so the `packages/react` build runs `babel-plugin-react-compiler` over `packages/react/src/**` before publishing JS. Prefer the bundler-supported transform path. If the active `tsdown` version cannot run the Babel plugin directly, add an explicit transform step to `packages/react`'s `build` script after TS emit and before publishing. The exit criteria are:

- `bun run build` produces `packages/react/dist/index.js` from compiler-transformed output.
- `packages/react/src/**` contains no manual memoization APIs (`useMemo`, `useCallback`, `React.memo`, `memo`).
- Consumers do not need to enable React Compiler to get `@hbfs-grid/react`'s compiled library output.

- [ ] **Step 3: Add a structural CSS placeholder**

Create `packages/react/src/styles.css`:

```css
/* @hbfs-grid/react structural styles. No visual opinions — themes live in @hbfs-grid/themes. */

.hbfs-grid {
  position: relative;
  display: grid;
  grid-template-rows: auto 1fr;
  overflow: hidden;
  contain: strict;
}
```

(Subsequent tasks expand this file.)

- [ ] **Step 4: Run `bun run build` to verify the compiled JS and styles.css copy**

Expected: `packages/react/dist/styles.css` exists alongside `dist/index.js`, and the JS build path has applied React Compiler.

- [ ] **Step 5: Commit**

```sh
git add packages/react/package.json packages/react/src/styles.css tsdown.config.ts
git commit -m "chore(react): add structural css export and compiler build"
```

### Task 4: `ReactColumnOverlay`, `CellRendererProps`, `RenderContext`, `HBFSGridProps`

**Files:**

- Create: `packages/react/src/types/react-column-overlay.ts`
- Create: `packages/react/src/types/hbfs-grid-props.ts`
- Test: `packages/react/src/types/types.test.tsx`

- [ ] **Step 1: Write failing compile-focused tests**

```tsx
import { describe, expect, it } from "vitest";
import type { ColumnOverlay } from "@hbfs-grid/core";
import type {
  HBFSGridProps,
  CellRendererProps,
  ReactColumnOverlay,
  RenderContext,
} from "./hbfs-grid-props";

interface Row { id: string; amount: number }

describe("ReactColumnOverlay", () => {
  it("extends the core ColumnOverlay structurally", () => {
    const overlay: ReactColumnOverlay<Row> = {
      id: "amount",
      header: "Amount",
      renderCell: ({ value }) => <span>{String(value)}</span>,
    };
    const asCore: ColumnOverlay<Row> = overlay;
    expect(asCore.id).toBe("amount");
  });

  it("CellRendererProps carries value/row/rowId/column/ctx", () => {
    const renderer: (props: CellRendererProps<Row>) => unknown = ({ value, rowId }) =>
      `${rowId}:${String(value)}`;
    expect(typeof renderer).toBe("function");
  });
});

describe("HBFSGridProps XOR typing", () => {
  it("controlled mode forbids inline fields", () => {
    /* @ts-expect-error: cannot supply `adapter` / `getRowId` when `api` is supplied */
    const bad: HBFSGridProps<Row> = { api: {} as never, adapter: {} as never, getRowId: () => "" };
    expect(bad).toBeTruthy();
  });
  it("inline mode forbids api", () => {
    /* @ts-expect-error: cannot supply `api` when `adapter` is supplied */
    const bad: HBFSGridProps<Row> = { adapter: {} as never, getRowId: () => "", api: {} as never };
    expect(bad).toBeTruthy();
  });
  it("inline mode requires getRowId", () => {
    /* @ts-expect-error: `getRowId` is required in inline mode */
    const bad: HBFSGridProps<Row> = { adapter: {} as never };
    expect(bad).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `types/react-column-overlay.ts` and `types/hbfs-grid-props.ts` exactly per the Type Design section above.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/types
git commit -m "feat(react): add ReactColumnOverlay and HBFSGridProps types"
```

### Task 5: Wire `defaultFormatValue` from `@hbfs-grid/core`

**Files:**

- (No new file in `@hbfs-grid/react` — `defaultFormatValue` ships in `@hbfs-grid/core` per Phase 2 Task 5 and ADR-0009.)
- Test: `packages/react/src/format/default-format-value.test.ts` (sanity-only — exercises the React-side wiring, not the core algorithm)

`defaultFormatValue` lives in `@hbfs-grid/core` because ADR-0009 reserves it for paths the React shell does not own (ARIA, copy-as-TSV, Phase 15 Excel display formatting, future non-React shells). Phase 3 imports it; this task adds no new formatter code, only a sanity test that catches packaging regressions.

- [ ] **Step 1: Write sanity test**

```ts
import { describe, expect, it } from "vitest";
import { defaultFormatValue } from "@hbfs-grid/core";

describe("React wiring: defaultFormatValue", () => {
  it("imports and resolves at runtime", () => {
    expect(typeof defaultFormatValue).toBe("function");
  });

  it("formats a currency value via the cached Intl path", () => {
    const result = defaultFormatValue(
      1234.5,
      { amount: 1234.5 },
      {
        kind: "schema",
        id: "price",
        column: { id: "price", field: "amount", type: "currency", currency: "USD" },
      },
      { locale: "en-US", messages: {}, now: () => 0 },
    );
    expect(result).toBe("$1,234.50");
  });
});
```

- [ ] **Step 2: Run test red**

Expected: fails if `@hbfs-grid/core` does not export `defaultFormatValue` yet — confirms Phase 2 Task 5 shipped before Phase 3 Task 5 can pass.

- [ ] **Step 3: Run test green**

This task adds no implementation. The full per-type behavior is unit-tested in Phase 2 Task 5's `default-format-value.test.ts`.

- [ ] **Step 4: Commit**

```sh
git add packages/react/src/format/default-format-value.test.ts
git commit -m "test(react): sanity-check core defaultFormatValue export"
```

### Task 6: `useGridApi` hook

**Files:**

- Create: `packages/react/src/hooks/use-grid-api.ts`
- Test: `packages/react/src/hooks/use-grid-api.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { InMemoryAdapter } from "@hbfs-grid/core";
import { useGridApi } from "./use-grid-api";

interface Row { id: string; amount: number }
const rows: Row[] = Array.from({ length: 10 }, (_, i) => ({ id: String(i), amount: i }));

// Hoisted: a fresh-identity `getRowId` is a deliberate grid-identity change and should recreate
// the GridApi. Consumers and tests MUST use a stable reference unless they intend to recreate.
const getRowId = (r: Row) => r.id;

const makeAdapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId,
  });

describe("useGridApi", () => {
  it("returns a stable GridApi across renders with the same options identity", () => {
    const adapter = makeAdapter();
    const { result, rerender } = renderHook(
      ({ adapter }) => useGridApi<Row>({ adapter, getRowId }),
      { initialProps: { adapter } },
    );
    const first = result.current;
    rerender({ adapter });
    expect(result.current).toBe(first);
  });

  it("recreates the GridApi when adapter identity changes; destroys the old one", () => {
    const adapterA = makeAdapter();
    const { result, rerender } = renderHook(
      ({ adapter }) => useGridApi<Row>({ adapter, getRowId }),
      { initialProps: { adapter: adapterA } },
    );
    const first = result.current;
    const adapterB = makeAdapter();
    rerender({ adapter: adapterB });
    expect(result.current).not.toBe(first);
    // first.destroy was called: mutators should now return a lifecycle error.
    const r = first.start();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("lifecycle");
  });

  it("recreates the GridApi when getRowId identity changes", () => {
    const adapter = makeAdapter();
    const getRowIdA = (r: Row) => r.id;
    const getRowIdB = (r: Row) => r.id;
    const { result, rerender } = renderHook(
      ({ getRowId }) => useGridApi<Row>({ adapter, getRowId }),
      { initialProps: { getRowId: getRowIdA } },
    );
    const first = result.current;
    rerender({ getRowId: getRowIdB });
    expect(result.current).not.toBe(first);
  });

  it("destroys the GridApi on unmount", () => {
    const adapter = makeAdapter();
    const { result, unmount } = renderHook(() => useGridApi<Row>({ adapter, getRowId }));
    const api = result.current;
    unmount();
    const r = api.refetch();
    expect(r.ok).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `use-grid-api.ts`:

```ts
import { useLayoutEffect, useState } from "react";
import { createGrid, type Adapter, type GridApi, type GridState } from "@hbfs-grid/core";
import type { ReactColumnOverlay } from "../types/react-column-overlay";

export interface UseGridApiOptions<TRow> {
  adapter: Adapter<TRow>;
  getRowId: (row: TRow) => string;
  columns?: readonly ReactColumnOverlay<TRow>[];
  initialState?: GridState<TRow>;
  enabled?: boolean;
  locale?: string;
  rowHeight?: number;
  prefetchRows?: number;
  maxRowsPerRequest?: number;
}

interface GridApiEntry<TRow> {
  api: GridApi<TRow>;
  adapter: Adapter<TRow>;
  getRowId: (row: TRow) => string;
  columns: readonly ReactColumnOverlay<TRow>[] | undefined;
  initialState: GridState<TRow> | undefined;
  shouldAutoStart: boolean;
}

const createEntry = <TRow,>(options: UseGridApiOptions<TRow>): GridApiEntry<TRow> => ({
  // Construct with `enabled: false` so abandoned concurrent renders and identity-transition
  // renders create only inert allocations: no scheduled fetch, no `adapter.subscribe` call,
  // no live-patch observer. The committed layout effect is the only place that calls `start()`.
  api: createGrid<TRow>({ ...options, enabled: false }),
  adapter: options.adapter,
  getRowId: options.getRowId,
  columns: options.columns,
  initialState: options.initialState,
  shouldAutoStart: options.enabled !== false,
});

const hasSameGridIdentity = <TRow,>(
  entry: GridApiEntry<TRow>,
  options: UseGridApiOptions<TRow>,
): boolean =>
  entry.adapter === options.adapter &&
  entry.getRowId === options.getRowId &&
  entry.columns === options.columns &&
  entry.initialState === options.initialState;

export const useGridApi = <TRow>(options: UseGridApiOptions<TRow>): GridApi<TRow> => {
  const [entry, setEntry] = useState(() => createEntry(options));
  const stale = !hasSameGridIdentity(entry, options);

  useLayoutEffect(() => {
    if (!stale) return;
    setEntry(createEntry(options));
  }, [stale, options.adapter, options.getRowId, options.columns, options.initialState]);

  // `enabled` is construction/start policy, not a dynamic pause switch. Changing it after
  // construction does not tear down the grid; callers use `api.start()` explicitly if they
  // created the hook with `enabled: false`.
  useLayoutEffect(() => {
    if (stale) return;
    if (entry.shouldAutoStart) entry.api.start();
    return () => entry.api.destroy();
  }, [entry, stale]);

  return entry.api;
};
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/hooks/use-grid-api.ts packages/react/src/hooks/use-grid-api.test.tsx
git commit -m "feat(react): add useGridApi hook with identity-driven recreate"
```

### Task 7: `HBFSGridProvider` context + `useGridSnapshot` + `useCellValue` hooks

**Files:**

- Create: `packages/react/src/hooks/use-grid-api-context.ts` (the `HBFSGridProvider` + `useGridApiContext` + `useCustomRenderers` that the rest of the shell consumes)
- Create: `packages/react/src/hooks/use-grid-snapshot.ts`
- Create: `packages/react/src/hooks/use-cell-value.ts`
- Test: `packages/react/src/hooks/use-cell-value.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
import { describe, expect, it } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { ReactNode } from "react";
import { InMemoryAdapter } from "@hbfs-grid/core";
import { useGridApi } from "./use-grid-api";
import { useCellValue } from "./use-cell-value";
import { HBFSGridProvider } from "./use-grid-api-context";

interface Row { id: string; amount: number }

const getRowId = (r: Row) => r.id;

// The hook reads from HBFSGridProvider context. The test wraps with a provider so the hook
// resolves the same way it would inside a <HBFSGrid> subtree at runtime.
const makeWrapper = (adapter: InMemoryAdapter<Row>) => {
  const Wrapper = ({ children }: { children: ReactNode }) => {
    const api = useGridApi<Row>({ adapter, getRowId });
    return <HBFSGridProvider value={{ api, customRenderers: {} } as never}>{children}</HBFSGridProvider>;
  };
  return Wrapper;
};

describe("useCellValue", () => {
  it("returns the current cell value and re-renders when (rowId, columnId) changes", async () => {
    const adapter = new InMemoryAdapter<Row>({
      rows: [{ id: "r1", amount: 10 }],
      columns: [{ id: "amount", field: "amount", type: "number" }],
      getRowId,
    });
    const { result } = renderHook(() => useCellValue("r1", "amount"), {
      wrapper: makeWrapper(adapter),
    });
    await act(async () => { await Promise.resolve(); });
    expect(result.current).toBe(10);

    await act(async () => {
      adapter.setData([{ id: "r1", amount: 999 }]);
      await Promise.resolve();
    });
    expect(result.current).toBe(999);
  });

  it("does not re-render when other cells change", async () => {
    /* spy on render count via useRef; mutate a different (rowId, columnId); assert render count unchanged */
  });

  it("throws a clear error when called outside any HBFSGrid subtree", () => {
    expect(() => renderHook(() => useCellValue("r1", "amount"))).toThrow(/HBFSGrid context is missing/);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `use-grid-api-context.ts`

The provider is created here (not in Task 8) so the hooks below have a real context to read from. Task 8 will *use* this provider when constructing `<HBFSGrid>`; this task *defines* it.

```ts
import { createContext, useContext } from "react";
import type { GridApi } from "@hbfs-grid/core";
import type { CustomRendererRegistry } from "../types/react-column-overlay";

interface HBFSGridContextValue<TRow> {
  api: GridApi<TRow>;
  customRenderers: CustomRendererRegistry<TRow>;
}

const HBFSGridContext = createContext<HBFSGridContextValue<unknown> | null>(null);

export const HBFSGridProvider = HBFSGridContext.Provider;

export const useGridApiContext = <TRow,>(): GridApi<TRow> => {
  const ctx = useContext(HBFSGridContext);
  if (!ctx) throw new Error("<HBFSGrid> context is missing — call this hook inside a <HBFSGrid> subtree.");
  return ctx.api as GridApi<TRow>;
};

export const useCustomRenderers = <TRow,>(): CustomRendererRegistry<TRow> => {
  const ctx = useContext(HBFSGridContext);
  if (!ctx) throw new Error("<HBFSGrid> context is missing.");
  return ctx.customRenderers as CustomRendererRegistry<TRow>;
};
```

- [ ] **Step 4: Implement** `use-grid-snapshot.ts`

```ts
import { useSyncExternalStore } from "react";
import type { GridApi, GridSnapshot } from "@hbfs-grid/core";

export const useGridSnapshot = <TRow>(api: GridApi<TRow>): GridSnapshot<TRow> =>
  useSyncExternalStore(api.subscribe, api.getSnapshot, api.getSnapshot);
```

- [ ] **Step 5: Implement** `use-cell-value.ts`

```ts
import { useSyncExternalStore } from "react";
import { useGridApiContext } from "./use-grid-api-context";

export const useCellValue = (rowId: string, columnId: string): unknown => {
  const api = useGridApiContext();
  return useSyncExternalStore(
    (listener) => api.subscribeCell(rowId, columnId, listener),
    () => api.getCellValue(rowId, columnId),
    () => api.getCellValue(rowId, columnId),
  );
};
```

- [ ] **Step 6: Run tests green**

- [ ] **Step 7: Commit**

```sh
git add packages/react/src/hooks/use-grid-api-context.ts packages/react/src/hooks/use-grid-snapshot.ts packages/react/src/hooks/use-cell-value.ts packages/react/src/hooks/use-cell-value.test.tsx
git commit -m "feat(react): add HBFSGrid context provider with snapshot and cell-value hooks"
```

### Task 8: `<HBFSGrid>` shell with XOR props

`HBFSGridProvider` / `useGridApiContext` / `useCustomRenderers` already exist (Task 7). This task wires `<HBFSGrid>` to construct or consume the api and wrap children in the provider.

**Files:**

- Create: `packages/react/src/components/hbfs-grid.tsx`
- Create: `packages/react/src/components/grid-view.tsx`
- Test: `packages/react/src/components/hbfs-grid.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { InMemoryAdapter } from "@hbfs-grid/core";
import { HBFSGrid } from "./hbfs-grid";

interface Row { id: string; amount: number }
const getRowId = (r: Row) => r.id;

describe("<HBFSGrid>", () => {
  it("renders a container with role='grid' in inline mode", () => {
    const adapter = new InMemoryAdapter<Row>({
      rows: [{ id: "1", amount: 10 }],
      columns: [{ id: "amount", field: "amount", type: "number" }],
      getRowId,
    });
    const { container } = render(<HBFSGrid adapter={adapter} getRowId={getRowId} />);
    expect(container.querySelector('[role="grid"]')).toBeTruthy();
  });

  it("accepts an externally-created GridApi in controlled mode", () => {
    /* render with useGridApi → pass api prop; assert role='grid' renders */
  });

  it("forwards customRenderers prop through to the cell-render dispatcher", () => {
    /* render a column with type: 'custom', subtype: 'mySub'; registry returns a recognisable node;
       assert that node appears in DOM */
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `hbfs-grid.tsx`

```tsx
import { useGridApi } from "../hooks/use-grid-api";
import { HBFSGridProvider } from "../hooks/use-grid-api-context";
import { GridView } from "./grid-view";
import type { HBFSGridProps } from "../types/hbfs-grid-props";
import type { GridApi } from "@hbfs-grid/core";

export const HBFSGrid = <TRow,>(props: HBFSGridProps<TRow>) => {
  // Dispatch on the discriminator. Each branch is its own component so each has a stable
  // hook-call order; Rules of Hooks are not violated by the conditional return because the
  // hooks live inside the child components, not in HBFSGrid itself.
  if ("api" in props && props.api) {
    return <HBFSGridControlled {...props} />;
  }
  return <HBFSGridInline {...(props as Extract<HBFSGridProps<TRow>, { adapter: unknown }>)} />;
};

const HBFSGridControlled = <TRow,>(props: Extract<HBFSGridProps<TRow>, { api: GridApi<TRow> }>) => {
  const customRenderers = props.customRenderers ?? {};
  return (
    <HBFSGridProvider value={{ api: props.api, customRenderers } as never}>
      <GridView api={props.api} slots={props} />
    </HBFSGridProvider>
  );
};

const HBFSGridInline = <TRow,>(props: Extract<HBFSGridProps<TRow>, { adapter: unknown }>) => {
  const api = useGridApi<TRow>(props);
  const customRenderers = props.customRenderers ?? {};
  return (
    <HBFSGridProvider value={{ api, customRenderers } as never}>
      <GridView api={api} slots={props} />
    </HBFSGridProvider>
  );
};
```

Note: switching between controlled and inline at runtime remounts the subtree (React sees a different component type). The typical case is one or the other consistently, so this is acceptable.

`grid-view.tsx` returns the skeleton DOM with `role="grid"` plus a content container; subsequent tasks fill in header + viewport + slots.

```tsx
import type { GridApi } from "@hbfs-grid/core";
import type { HBFSGridSlots } from "../types/hbfs-grid-props";

export const GridView = <TRow,>({ api, slots }: { api: GridApi<TRow>; slots: HBFSGridSlots<TRow> }) => {
  return (
    <div className="hbfs-grid" role="grid">
      {/* Header row added in Task 9, viewport in Task 10 */}
    </div>
  );
};
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/components/hbfs-grid.tsx packages/react/src/components/grid-view.tsx packages/react/src/components/hbfs-grid.test.tsx
git commit -m "feat(react): add HBFSGrid shell with XOR props"
```

### Task 9: Sticky header row

**Files:**

- Create: `packages/react/src/components/header.tsx`
- Modify: `packages/react/src/components/grid-view.tsx`
- Modify: `packages/react/src/styles.css`
- Test: `packages/react/src/components/header.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
describe("<Header>", () => {
  it("renders one columnheader per visible non-pinned column with header text", async () => { /* … */ });
  it("renders ARIA columnheader cells with absolute aria-colindex (1-based)", async () => { /* … */ });
  it("renders aria-sort when GridState.sort references the column", async () => { /* … */ });
  it("renders aria-sort='none' for unsorted sortable columns", async () => { /* … */ });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement**

`header.tsx`:

```tsx
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";

export const Header = <TRow,>() => {
  const api = useGridApiContext<TRow>();
  const snapshot = useGridSnapshot(api);
  const { columnLayout } = snapshot;
  const renderColumn = (col: (typeof columnLayout.visibleMain)[number], colIndex: number) => {
    const overlay = col.kind === "schema" ? col.overlay : col.overlay;
    const sortClause = api.getState().sort?.find((s) => s.field === (col.kind === "schema" ? col.column.field : undefined));
    const ariaSort = sortClause ? sortClause.direction === "asc" ? "ascending" : "descending" : "none";
    return (
      <div
        key={col.id}
        role="columnheader"
        aria-colindex={colIndex + 1}
        aria-sort={ariaSort}
        className="hbfs-grid-header-cell"
        style={{ width: columnLayout.widths[col.id] }}
      >
        {overlay?.header ?? col.id}
      </div>
    );
  };
  return (
    <div role="row" aria-rowindex={1} className="hbfs-grid-header">
      {columnLayout.visibleStart.map((c, i) => renderColumn(c, i))}
      {columnLayout.visibleMain.map((c, i) => renderColumn(c, columnLayout.visibleStart.length + i))}
      {columnLayout.visibleEnd.map((c, i) =>
        renderColumn(c, columnLayout.visibleStart.length + columnLayout.visibleMain.length + i),
      )}
    </div>
  );
};
```

`grid-view.tsx` adds `<Header />` above the (still empty) viewport area.

`styles.css` adds:

```css
.hbfs-grid-header {
  position: sticky;
  top: 0;
  display: flex;
  z-index: 1;
}
.hbfs-grid-header-cell {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  flex: 0 0 auto;
}
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/components/header.tsx packages/react/src/components/grid-view.tsx packages/react/src/styles.css packages/react/src/components/header.test.tsx
git commit -m "feat(react): add sticky header row with ARIA columnheader and aria-sort"
```

### Task 10: Vertical virtualization (scroll container + `setViewport`)

**Files:**

- Create: `packages/react/src/components/viewport.tsx`
- Modify: `packages/react/src/components/grid-view.tsx`
- Modify: `packages/react/src/styles.css`
- Test: `packages/react/src/components/viewport.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
describe("<Viewport>", () => {
  it("renders a scroll container with role='rowgroup' and inner spacer sized totalRows*rowHeight", async () => { /* … */ });
  it("calls gridApi.setViewport on scroll and on ResizeObserver", async () => {
    /* fire scroll event with scrollTop=500; assert setViewport called with { scrollTop: 500 } */
  });
  it("renders only visible rows + prefetch margin (bounded DOM count)", async () => {
    /* construct 1000-row in-memory adapter; assert rendered rows.length < 50 */
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement**

`viewport.tsx`:

```tsx
import { useEffect, useRef } from "react";
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import { RowPool } from "./row-pool"; // implemented in Task 11

export const Viewport = <TRow,>() => {
  const api = useGridApiContext<TRow>();
  const snapshot = useGridSnapshot(api);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      api.setViewport({ containerHeight: el.clientHeight, containerWidth: el.clientWidth });
    });
    observer.observe(el);
    api.setViewport({ containerHeight: el.clientHeight, containerWidth: el.clientWidth });
    return () => observer.disconnect();
  }, [api]);

  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    api.setViewport({ scrollTop: e.currentTarget.scrollTop, scrollLeft: e.currentTarget.scrollLeft });
  };

  const totalRows = snapshot.totalCount ?? snapshot.rows.length;
  const innerHeight = totalRows * snapshot.viewport.rowHeight;
  return (
    <div
      ref={containerRef}
      className="hbfs-grid-viewport"
      role="rowgroup"
      onScroll={onScroll}
    >
      <div className="hbfs-grid-viewport-spacer" style={{ height: innerHeight }}>
        <RowPool<TRow> />
      </div>
    </div>
  );
};
```

`grid-view.tsx` adds `<Viewport />` below `<Header />`.

`styles.css` adds:

```css
.hbfs-grid-viewport {
  position: relative;
  overflow: auto;
  contain: strict;
}
.hbfs-grid-viewport-spacer {
  position: relative;
  width: 100%;
}
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/components/viewport.tsx packages/react/src/components/grid-view.tsx packages/react/src/styles.css packages/react/src/components/viewport.test.tsx
git commit -m "feat(react): add scroll container with setViewport plumbing"
```

### Task 11: Row pool with imperative cell-text mutation

**Files:**

- Create: `packages/react/src/components/row-pool.tsx`
- Create: `packages/react/src/components/default-text-cell.tsx`
- Test: `packages/react/src/components/row-pool.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
describe("<RowPool>", () => {
  it("renders one role='row' per visible index in the snapshot", async () => { /* … */ });
  it("recycles DOM nodes across scroll (row element identity remains stable per pool slot)", async () => { /* … */ });
  it("imperatively mutates textContent on cell-update without re-rendering the row component", async () => {
    /* spy on the cell <div> via querySelector; dispatch a cell-update patch; assert textContent
       changed and that the React render count for the row component didn't increment */
  });
  it("re-formats a cross-field overlay formatter cell when an *adjacent* field patches", async () => {
    /* column A has overlay.formatValue = (value, row) => `${row.amount} × ${row.quantity}`
       column A subscribes via subscribeRow (crossField = true)
       dispatch a cell-update for column B (e.g. quantity) — assert A's textContent re-formats */
  });
  it("does NOT re-format value-only default-formatter cells on adjacent field patches", async () => {
    /* default number column for A; dispatch cell-update for B; assert A's textContent unchanged
       (subscribeCell would not have fired) — perf assertion */
  });
  it("uses aria-rowindex = (visible-index + 2) for body rows (header is rowindex 1)", async () => { /* … */ });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement**

`default-text-cell.tsx`:

```tsx
import { useLayoutEffect, useRef } from "react";
import type { GridApi } from "@hbfs-grid/core";

export interface DefaultTextCellProps<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  columnId: string;
  /**
   * Whether this cell's formatter may read other fields of the row. Set when the column overlay
   * provides a `formatValue`. Core defaults (number/currency/date/boolean/enum/string) are
   * value-only and leave this `false`, keeping the per-cell subscription perf-friendly.
   */
  crossField: boolean;
}

export const DefaultTextCell = <TRow,>({ api, rowId, columnId, crossField }: DefaultTextCellProps<TRow>) => {
  const ref = useRef<HTMLDivElement>(null);
  const textRef = useRef<Text | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!textRef.current) {
      textRef.current = document.createTextNode("");
      el.textContent = "";
      el.appendChild(textRef.current);
    }
    // `getFormattedCellValue` reads fresh `(value, row, column, ctx)` at call time. The closure
    // carries *no* row payload, so the read itself is never stale.
    // Mutate the retained Text node's nodeValue instead of assigning `el.textContent`, so browser
    // tests can distinguish the intended characterData mutation from childList replacement.
    const update = () => { textRef.current!.nodeValue = api.getFormattedCellValue(rowId, columnId); };
    update();
    return crossField
      ? api.subscribeRow(rowId, update)         // overlay formatter may depend on other fields
      : api.subscribeCell(rowId, columnId, update); // default formatter — own value only
  }, [api, rowId, columnId, crossField]);
  return <div ref={ref} role="gridcell" className="hbfs-grid-cell" />;
};
```

`row-pool.tsx` consumes `snapshot.viewport` and `snapshot.rows` to compute which absolute indices are visible, then renders the slice via `<Row>` components. Each row component receives a stable `rowId` and renders cells via `<Cell>` (Task 12). The "row pool" terminology here refers to React matching the same component instances when the visible row index range shifts — React's keyed account handles the recycling.

```tsx
import { useGridApiContext } from "../hooks/use-grid-api-context";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import { Cell } from "./cell";

export const RowPool = <TRow,>() => {
  const api = useGridApiContext<TRow>();
  const snapshot = useGridSnapshot(api);
  const { viewport, rows, rowsStartIndex, rowIdByIndex, columnLayout } = snapshot;
  // `rows` is already the visible+prefetch slice; iterate it directly. The absolute index of
  // `rows[0]` is `rowsStartIndex`. `rowIdByIndex` is a parallel array so the renderer never has
  // to invoke `getRowId(row)` (which could be expensive for value-getter columns).
  return (
    <>
      {rows.map((row, i) => {
        const absoluteIndex = rowsStartIndex + i;
        const rowId = rowIdByIndex[i] ?? "";
        return (
          <div
            key={rowId}
            data-row-id={rowId}
            role="row"
            aria-rowindex={absoluteIndex + 2}
            className="hbfs-grid-row"
            style={{
              position: "absolute",
              top: absoluteIndex * viewport.rowHeight,
              height: viewport.rowHeight,
              display: "flex",
            }}
          >
            {columnLayout.visibleMain.map((col) => (
              <Cell key={col.id} api={api} rowId={rowId} row={row} column={col} />
            ))}
          </div>
        );
      })}
    </>
  );
};
```

**Phase 2 contract reference.** Two snapshot fields used above are part of Phase 2's published `GridSnapshot` (Type Design + initial-snapshot defaults + `planAndFetch` write site + exit criterion):

- `snapshot.rowsStartIndex: number` — absolute index of `rows[0]` in the materialized view (zero when the visible range begins at the dataset start).
- `snapshot.rowIdByIndex: readonly string[]` — parallel to `snapshot.rows`, so `rowIdByIndex[i]` is the `getRowId(rows[i])` result.

Phase 2's `RowCacheEntry.rowIdByIndex` is the source; the snapshot builder projects both fields alongside `rows`. The contract is invariant: `rows`, `rowsStartIndex`, and `rowIdByIndex` are always aligned, so this row pool never has to invoke `getRowId(row)` or infer absolute indices from array position alone.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/components/row-pool.tsx packages/react/src/components/default-text-cell.tsx packages/react/src/components/row-pool.test.tsx
git commit -m "feat(react): add virtualized row pool with imperative cell mutation"
```

### Task 12: Cell-render dispatch (overlay → registry → default)

**Files:**

- Create: `packages/react/src/components/cell.tsx`
- Test: `packages/react/src/components/cell.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
describe("<Cell> render precedence", () => {
  it("invokes overlay.renderCell when provided", async () => { /* … */ });
  it("falls back to customRenderers[subtype] when overlay.renderCell is absent (view-only custom column)", async () => { /* … */ });
  it("falls back to customRenderers[subtype] for adapter-declared (schema) custom columns with subtype", async () => {
    /* schema declares { id: "match", field: "confidence", type: "custom", subtype: "confidence" }
       customRenderers.confidence renders a recognisable test node
       overlay does NOT supply renderCell
       assert the registered component renders, not <DefaultTextCell> */
  });
  it("falls back to <DefaultTextCell> when neither overlay nor registry matches", async () => { /* … */ });
  it("never imperatively mutates DOM for overlay-rendered or registry-rendered cells", async () => { /* … */ });
});

describe("<Cell> live updates", () => {
  it("re-renders overlay.renderCell on a cell-update for the same (rowId, columnId)", async () => {
    /* overlay.renderCell = ({ value }) => <span>{String(value)}</span>
       dispatch cell-update for (rowId, columnId) → assert span text reflects new value
       assert overlay.renderCell was invoked again (spy count incremented) */
  });
  it("re-renders overlay.renderCell on a cell-update for an *adjacent* field of the same row", async () => {
    /* overlay.renderCell = ({ value, row }) => <span>{row.amount + row.quantity}</span>
       dispatch cell-update for (rowId, quantity) → assert span text re-renders with the new sum */
  });
  it("does NOT subscribe / re-render when no overlay.renderCell is supplied", async () => {
    /* default text cell path; assert subscribeRow is not called by Cell wrapper (only DefaultTextCell
       sets up its own subscribeCell / subscribeRow) */
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement**

```tsx
import { useEffect, useReducer } from "react";
import type { GridApi, NormalizedColumn, CustomColumnDef } from "@hbfs-grid/core";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";
import { useCustomRenderers } from "../hooks/use-grid-api-context";
import { DefaultTextCell } from "./default-text-cell";
import type { ReactColumnOverlay } from "../types/react-column-overlay";

export interface CellProps<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  row: TRow;
  column: NormalizedColumn<TRow>;
}

const subtypeOf = <TRow,>(column: NormalizedColumn<TRow>): string | undefined => {
  if (column.kind === "schema" && column.column.type === "custom") {
    return (column.column as CustomColumnDef<TRow>).subtype;
  }
  if (column.kind === "view-only" && column.overlay.type === "custom") {
    return column.overlay.subtype;
  }
  return undefined;
};

/**
 * Forces a re-render of the cell whenever any patch touches `rowId`, but only when
 * `enabled` is true. This cannot use useSyncExternalStore with a constant snapshot because React
 * would compare equal snapshots and bail out; the subscription explicitly bumps local state.
 */
const useRowVersionTrigger = <TRow,>(api: GridApi<TRow>, rowId: string, enabled: boolean) => {
  const [, bump] = useReducer((v: number) => v + 1, 0);
  useEffect(() => {
    if (!enabled) return;
    return api.subscribeRow(rowId, bump);
  }, [api, rowId, enabled]);
};

export const Cell = <TRow,>({ api, rowId, row, column }: CellProps<TRow>) => {
  const snapshot = useGridSnapshot(api);
  const customRenderers = useCustomRenderers<TRow>();
  const overlay = (column.kind === "schema" ? column.overlay : column.overlay) as
    | ReactColumnOverlay<TRow>
    | undefined;
  // Overlay `renderCell` is a function, not a component, so it cannot call hooks itself. The
  // cell wrapper auto-subscribes to row-level patches and re-renders, then re-invokes the
  // function with fresh value. This is the only live-update path for overlay `renderCell`.
  useRowVersionTrigger(api, rowId, overlay?.renderCell != null);
  const value = api.getCellValue(rowId, column.id);
  const currentRow = api.getRow(rowId) ?? row;
  const ctx = {
    locale: "en-US", // Future Phase 6 themes / Phase 20 i18n bridge override.
    messages: {},
    now: () => Date.now(),
    gridApi: api,
    isFocused: snapshot.focusedCell?.rowId === rowId && snapshot.focusedCell?.field === column.id,
    isSelected:
      snapshot.selection.kind === "explicit" && snapshot.selection.rowIds.has(rowId),
    isInRangeSelection: false,
  };
  if (overlay?.renderCell) {
    return (
      <div role="gridcell" className="hbfs-grid-cell">
        {overlay.renderCell({ value, row: currentRow, rowId, column, ctx })}
      </div>
    );
  }
  const subtype = subtypeOf(column);
  if (subtype) {
    const Registered = customRenderers[subtype];
    if (Registered) {
      // Registered renderers are React components — they may call `useCellValue` or
      // `useGridSnapshot` themselves for fine-grained subscription. We pass the current value
      // as a prop, and the component decides whether to subscribe further.
      return (
        <div role="gridcell" className="hbfs-grid-cell">
          <Registered value={value} row={currentRow} rowId={rowId} column={column} ctx={ctx} />
        </div>
      );
    }
  }
  // Default text cell reads via gridApi.getFormattedCellValue (always fresh state). When the
  // overlay supplies a custom `formatValue`, it may read other fields of the row; subscribe at
  // row-level so a patch to *any* field on this row re-formats the cell. Otherwise the column
  // uses the core `defaultFormatValue` (own value only) and a per-cell subscription is enough.
  const crossField = overlay?.formatValue != null;
  return (
    <DefaultTextCell api={api} rowId={rowId} columnId={column.id} crossField={crossField} />
  );
};
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/components/cell.tsx packages/react/src/components/cell.test.tsx
git commit -m "feat(react): add cell dispatch (overlay → registry → default text)"
```

### Task 13: Read-only pinned columns

**Files:**

- Create: `packages/react/src/components/pinned-column-pane.tsx`
- Modify: `packages/react/src/components/header.tsx`
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/styles.css`
- Test: `packages/react/src/components/pinned-column-pane.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
describe("pinned column panes", () => {
  it("renders left pinned columns in a sticky inline-start container", async () => { /* … */ });
  it("renders right pinned columns in a sticky inline-end container", async () => { /* … */ });
  it("does not duplicate pinned columns in the main scroll area", async () => { /* … */ });
  it("uses logical CSS properties so RTL flips the panes", async () => {
    /* render container with dir='rtl'; assert inline-start pane visually positioned on the right */
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement**

The header and row-pool render three column slices: `visibleStart` (left pinned), `visibleMain` (scrollable), `visibleEnd` (right pinned). Pinned cells render inside dedicated sticky containers; main cells live in the scrollable area.

```css
/* styles.css additions */
.hbfs-grid-pane-start, .hbfs-grid-pane-end {
  position: sticky;
  z-index: 1;
}
.hbfs-grid-pane-start { inset-inline-start: 0; }
.hbfs-grid-pane-end   { inset-inline-end: 0; }
```

`<Header>` and `<RowPool>` each render `visibleStart` inside a `.hbfs-grid-pane-start` sub-row, `visibleMain` inline, and `visibleEnd` inside a `.hbfs-grid-pane-end` sub-row. Cells maintain their absolute `aria-colindex` (1-based across the entire normalized column list) regardless of which pane they live in.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/components/pinned-column-pane.tsx packages/react/src/components/header.tsx packages/react/src/components/row-pool.tsx packages/react/src/styles.css packages/react/src/components/pinned-column-pane.test.tsx
git commit -m "feat(react): add read-only pinned column panes with RTL-aware sticky positioning"
```

### Task 14: Horizontal column virtualization

ADR-0004 requires horizontal column virtualization in the MVP renderer. Phase 2's `ColumnLayoutState.visibleMain` lists *all* unpinned visible columns; this task adds a horizontal slicing pass over that list so the header and row pool only mount cells within (or near) the horizontal viewport.

**Files:**

- Create: `packages/react/src/components/horizontal-window.ts` (pure helper)
- Modify: `packages/react/src/components/header.tsx`
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/styles.css`
- Test: `packages/react/src/components/horizontal-window.test.ts`
- Test: `packages/react/src/components/row-pool.test.tsx` (extend with horizontal-bounds assertions)

- [ ] **Step 1: Write failing tests for `computeHorizontalWindow`**

```ts
import { describe, expect, it } from "vitest";
import { computeHorizontalWindow } from "./horizontal-window";

const widths = { a: 120, b: 120, c: 120, d: 120, e: 120, f: 120, g: 120, h: 120, i: 120, j: 120 };
const order = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];

describe("computeHorizontalWindow", () => {
  it("returns the first window at scrollLeft=0", () => {
    const win = computeHorizontalWindow({
      order,
      widths,
      scrollLeft: 0,
      containerWidth: 400,
      prefetchColumns: 0,
    });
    // 400px / 120px ≈ 3.33 → first 4 columns to cover the viewport
    expect(win.firstIndex).toBe(0);
    expect(win.lastIndex).toBe(3);
    expect(win.offsets["a"]).toBe(0);
    expect(win.offsets["d"]).toBe(360);
  });

  it("scrolls right exposes later columns and clamps prefetch to bounds", () => {
    const win = computeHorizontalWindow({
      order,
      widths,
      scrollLeft: 720,
      containerWidth: 400,
      prefetchColumns: 2,
    });
    expect(win.firstIndex).toBe(Math.max(0, 6 - 2)); // first visible is "g" (idx 6); -2 prefetch
    expect(win.lastIndex).toBeGreaterThanOrEqual(9);
    expect(win.lastIndex).toBeLessThanOrEqual(9);
  });

  it("totalWidth equals the sum of all widths", () => {
    const win = computeHorizontalWindow({
      order, widths, scrollLeft: 0, containerWidth: 400, prefetchColumns: 0,
    });
    expect(win.totalWidth).toBe(1200);
  });

  it("handles a viewport wider than the dataset (no slicing needed)", () => {
    const win = computeHorizontalWindow({
      order, widths, scrollLeft: 0, containerWidth: 10_000, prefetchColumns: 0,
    });
    expect(win.firstIndex).toBe(0);
    expect(win.lastIndex).toBe(9);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement `horizontal-window.ts`**

```ts
export interface HorizontalWindow {
  firstIndex: number;     // index into the column order array (main pane)
  lastIndex: number;
  /** Pixel offset of each column from the start of the main pane, keyed by columnId. */
  offsets: Record<string, number>;
  /** Sum of widths of all main-pane columns. */
  totalWidth: number;
}

export interface ComputeHorizontalWindowInput {
  order: readonly string[];                 // main-pane column ids, render order
  widths: Readonly<Record<string, number>>; // column widths from ColumnLayoutState.widths
  scrollLeft: number;
  containerWidth: number;
  prefetchColumns: number;                  // configurable; default ~3
}

export const computeHorizontalWindow = (input: ComputeHorizontalWindowInput): HorizontalWindow => {
  const { order, widths, scrollLeft, containerWidth, prefetchColumns } = input;
  const offsets: Record<string, number> = {};
  let running = 0;
  let firstVisible = -1;
  let lastVisible = -1;
  for (let i = 0; i < order.length; i += 1) {
    const id = order[i]!;
    const w = widths[id] ?? 0;
    offsets[id] = running;
    if (firstVisible === -1 && running + w > scrollLeft) firstVisible = i;
    if (running < scrollLeft + containerWidth) lastVisible = i;
    running += w;
  }
  if (firstVisible === -1) firstVisible = order.length - 1;
  return {
    firstIndex: Math.max(0, firstVisible - prefetchColumns),
    lastIndex: Math.min(order.length - 1, lastVisible + prefetchColumns),
    offsets,
    totalWidth: running,
  };
};
```

- [ ] **Step 4: Thread the window through `<Header>` and `<RowPool>`**

Both components compute `computeHorizontalWindow` from `snapshot.viewport.scrollLeft` + `snapshot.viewport.containerWidth` + `snapshot.columnLayout.widths` + the main-pane id list. They render:

- A scrollable inner container with `width: totalWidth`.
- Only `order.slice(firstIndex, lastIndex + 1)` cells, each absolutely positioned at `left: offsets[id]`.
- Pinned panes (Task 13) are unchanged — pinned columns always render in full.

Add `prefetchColumns?: number` to `CreateGridOptions` reference? It's a renderer concern, not a core concern — keep it as a prop on `<HBFSGrid>` instead (default 3). The shell stores it in component state, not in `GridApi`.

**Important alignment**: the same `computeHorizontalWindow` result must feed `<Header>` and `<RowPool>` for a given snapshot. Compute it in their nearest shared parent and pass the result down, or compute it in a pure helper from identical inputs. Do not add manual memo hooks; React Compiler owns render-expression optimization.

- [ ] **Step 5: Extend `<RowPool>` test**

```tsx
it("renders only horizontally-visible main columns plus prefetch margin", async () => {
  /* Construct a 50-column adapter. Default `prefetchColumns: 3`. Assert that the rendered
     [role='gridcell'] count per row equals (visible main columns + 2*prefetch + pinned).
     Scroll horizontally; assert the window shifts. */
});

it("header columns align horizontally with their body cells", async () => {
  /* Read computed left offsets for header cells and body cells of the same column id;
     assert they match within a 1px tolerance. */
});
```

- [ ] **Step 6: Update `styles.css`**

```css
.hbfs-grid-row-inner, .hbfs-grid-header-inner {
  position: relative;
  /* Width is set inline from horizontal window totalWidth. */
}
```

- [ ] **Step 7: Run all tests green**

- [ ] **Step 8: Commit**

```sh
git add packages/react/src/components/horizontal-window.ts packages/react/src/components/horizontal-window.test.ts packages/react/src/components/header.tsx packages/react/src/components/row-pool.tsx packages/react/src/components/row-pool.test.tsx packages/react/src/styles.css
git commit -m "feat(react): add horizontal column virtualization"
```

### Task 15: Loading / refreshing / error / empty slot props with defaults

**Files:**

- Create: `packages/react/src/components/slots.tsx`
- Modify: `packages/react/src/components/grid-view.tsx`
- Modify: `packages/react/src/styles.css`
- Test: `packages/react/src/components/slots.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
describe("HBFSGrid slots", () => {
  it("renders the default skeleton when queryState is 'loading' with no lastGood", async () => { /* … */ });
  it("renders the default error banner when queryState is 'error'", async () => { /* … */ });
  it("renders the default empty state when rows are empty and queryState is 'success'", async () => { /* … */ });
  it("uses the consumer-provided renderLoading slot when supplied", async () => { /* … */ });
  it("sets aria-busy='true' on the grid container during loading and refreshing", async () => { /* … */ });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `slots.tsx`:

```tsx
import type { GridError } from "@hbfs-grid/core";

export const LoadingSkeleton = () => (
  <div className="hbfs-grid-loading-skeleton" aria-hidden="true">
    {Array.from({ length: 10 }).map((_, i) => (
      <div key={i} className="hbfs-grid-loading-skeleton-row" />
    ))}
  </div>
);

export const ErrorBanner = ({ error }: { error: GridError }) => (
  <div role="alert" className="hbfs-grid-error-banner">
    {error.message}
  </div>
);

export const EmptyState = () => (
  <div role="status" className="hbfs-grid-empty-state">
    No rows match.
  </div>
);
```

`grid-view.tsx` consumes `snapshot.queryState.kind`. **Phase 2 preserves `snapshot.rows` / `snapshot.rowsStartIndex` / `snapshot.rowIdByIndex` across `refreshing` and `error` transitions until the next `commitSuccess` replaces them** — the renderer always reads those three fields directly, never from `queryState.lastGood`. `queryState.lastGood` is metadata-only (a "this data is stale since T" marker) and does not feed the render pipeline:

- `idle` → blank viewport.
- `loading` with empty `snapshot.rows` → render loading slot (consumer-supplied or `<LoadingSkeleton />`); set `aria-busy="true"` on the grid container.
- `loading` / `refreshing` with non-empty `snapshot.rows` → render rows normally; set `aria-busy="true"` (the previously rendered slice is preserved, so virtualization keeps working).
- `success` with empty `snapshot.rows` → render `<EmptyState />`.
- `error` with non-empty `snapshot.rows` → render rows + `<ErrorBanner />` overlay; consumers can dim via theme tokens.
- `error` with empty `snapshot.rows` → render only `<ErrorBanner />`.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/components/slots.tsx packages/react/src/components/grid-view.tsx packages/react/src/styles.css packages/react/src/components/slots.test.tsx
git commit -m "feat(react): add loading/refreshing/error/empty slots with structural defaults"
```

### Task 16: ARIA minimum + aria-live status region

**Files:**

- Create: `packages/react/src/aria/aria-attrs.ts`
- Modify: `packages/react/src/components/grid-view.tsx`
- Modify: `packages/react/src/components/header.tsx`
- Modify: `packages/react/src/components/row-pool.tsx`
- Test: `packages/react/src/aria/aria-attrs.test.ts`
- Test: `packages/react/src/components/aria.test.tsx`

- [ ] **Step 1: Write failing tests**

```ts
describe("aria-attrs helpers", () => {
  it("computeAriaRowIndex returns dataIndex + 2 (header is row 1)", () => { /* … */ });
  it("omits aria-rowcount when totalCount is undefined", () => { /* … */ });
  it("emits aria-sort='ascending' | 'descending' | 'none'", () => { /* … */ });
});

describe("<HBFSGrid> ARIA shape", () => {
  it("has role='grid' with aria-colcount equal to visible-column count", async () => { /* … */ });
  it("omits aria-rowcount in incremental-window mode when totalCount is absent", async () => { /* … */ });
  it("sets aria-busy='true' during loading and refreshing", async () => { /* … */ });
  it("announces 'N rows loaded' once via aria-live region after first success", async () => { /* … */ });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `aria-attrs.ts` helpers and wire them into the components.

The `aria-live` region is a `role="status"` element added in `grid-view.tsx`; it watches `snapshot.queryState` transitions and emits one message on `loading → success` (first load), then stays quiet until Phase 4 expands announcements.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/aria packages/react/src/components/grid-view.tsx packages/react/src/components/header.tsx packages/react/src/components/row-pool.tsx
git commit -m "feat(react): add ARIA Phase 3 minimum with aria-live announcements"
```

### Task 17: Pending intent fulfilment + DOM event bridges

**Files:**

- Create: `packages/react/src/intent/pending-intents.ts`
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/components/viewport.tsx`
- Test: `packages/react/src/intent/pending-intents.test.tsx`

- [ ] **Step 1: Write failing tests**

```tsx
describe("pending intents", () => {
  it("fulfils pendingScrollRequest via the row element map and acks the intent id", async () => { /* … */ });
  it("fulfils pendingFocusRequest by calling element.focus() on the target row element", async () => { /* … */ });
  it("survives row ids containing CSS-significant characters", async () => {
    /* row id like `weird"id]\\:` — the row map lookup is selector-free, so this works.
       Assert scrollToRow succeeds and intent acks. */
  });
});

describe("DOM event bridges", () => {
  it("calls gridApi._notifyRowClick with the right rowId and modifiers on click", async () => { /* … */ });
  it("calls gridApi._notifyRowFocus on focus", async () => { /* … */ });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `pending-intents.ts`

A row-id-to-element map is maintained by the row pool (each rendered row registers its DOM node via `ref` callback). Pending intents look up directly in the map — no CSS selector parsing, so row ids containing quotes, brackets, backslashes, colons, or any other selector-significant character are safe by construction.

```tsx
// row-element-map.ts
import { createContext, useContext } from "react";

export type RowElementMap = Map<string, HTMLElement>;

const RowElementMapContext = createContext<RowElementMap | null>(null);
export const RowElementMapProvider = RowElementMapContext.Provider;
export const useRowElementMap = (): RowElementMap => {
  const m = useContext(RowElementMapContext);
  if (!m) throw new Error("RowElementMap context missing.");
  return m;
};
```

```tsx
// pending-intents.ts
import { useEffect } from "react";
import type { GridApi } from "@hbfs-grid/core";
import type { RowElementMap } from "./row-element-map";

export const usePendingIntents = <TRow,>(
  api: GridApi<TRow>,
  rowMap: RowElementMap,
) => {
  const snapshot = api.getSnapshot();
  const scrollReq = snapshot.pendingScrollRequest;
  useEffect(() => {
    if (!scrollReq) return;
    const el = rowMap.get(scrollReq.rowId);
    if (el) {
      el.scrollIntoView({
        block: scrollReq.opts?.align ?? "center",
        behavior: scrollReq.opts?.behavior ?? "auto",
      });
    }
    api._ackScrollRequest(scrollReq.id);
  }, [api, scrollReq, rowMap]);

  const focusReq = snapshot.pendingFocusRequest;
  useEffect(() => {
    if (!focusReq) return;
    const el = rowMap.get(focusReq.rowId);
    el?.focus();
    api._ackFocusRequest(focusReq.id);
  }, [api, focusReq, rowMap]);
};
```

`row-pool.tsx` consumes the map via `useRowElementMap` and registers each rendered row via a ref callback:

```tsx
const rowMap = useRowElementMap();
return rows.map((row, i) => (
  <div
    key={rowIdByIndex[i]}
    ref={(el) => {
      const rowId = rowIdByIndex[i]!;
      if (el) rowMap.set(rowId, el);
      else rowMap.delete(rowId);
    }}
    role="row"
    /* …onClick/onFocus handlers… */
  />
));
```

`onClick` / `onFocus` handlers on the row element call `api._notifyRowClick(rowId, { shift: e.shiftKey, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey })` and `api._notifyRowFocus(rowId, "mouse")`.

The map lives in `<HBFSGridProvider>` (or a child provider in `GridView`), created once per grid mount. Rows register/unregister via ref callbacks; lookups are O(1) and safe for any row id string.

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/intent packages/react/src/components/row-pool.tsx packages/react/src/components/viewport.tsx packages/react/src/intent/pending-intents.test.tsx
git commit -m "feat(react): fulfil pending intents and bridge DOM events to GridApi"
```

### Task 18: Public exports + index

**Files:**

- Modify: `packages/react/src/index.ts`

- [ ] **Step 1: Write a failing import test**

Create `packages/react/src/exports.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import * as HbfsGrid from "./index";

describe("@hbfs-grid/react public exports", () => {
  it("exports HBFSGrid, useGridApi, useCellValue", () => {
    expect(typeof HbfsGrid.HBFSGrid).toBe("function");
    expect(typeof HbfsGrid.useGridApi).toBe("function");
    expect(typeof HbfsGrid.useCellValue).toBe("function");
  });
  it("does not export internal renderer plumbing", () => {
    expect("DefaultTextCell" in HbfsGrid).toBe(false);
    expect("RowPool" in HbfsGrid).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests red**

- [ ] **Step 3: Implement** `index.ts`:

```ts
export { HBFSGrid } from "./components/hbfs-grid";
export { useGridApi } from "./hooks/use-grid-api";
export { useCellValue } from "./hooks/use-cell-value";
export type {
  HBFSGridProps,
  HBFSGridSlots,
  RenderContext,
} from "./types/hbfs-grid-props";
export type {
  ReactColumnOverlay,
  CellRendererProps,
  CustomRendererRegistry,
} from "./types/react-column-overlay";
```

- [ ] **Step 4: Run tests green**

- [ ] **Step 5: Commit**

```sh
git add packages/react/src/index.ts packages/react/src/exports.test.ts
git commit -m "feat(react): finalize public exports"
```

### Task 19: Examples app `basic.tsx` demo

**Files:**

- Modify: `apps/examples/src/main.tsx`
- Create: `apps/examples/src/basic.tsx`
- Modify: `apps/examples/index.html` (page title only)

- [ ] **Step 1: Write the example** — render a `<HBFSGrid>` against an in-memory adapter with 100 000 rows, plus a "Patch random cell" button that calls `adapter.setData` on a clone of the dataset with one mutated cell

```tsx
// basic.tsx
import { useEffect, useRef, useState } from "react";
import { HBFSGrid, useGridApi } from "@hbfs-grid/react";
import "@hbfs-grid/react/styles.css";
import { InMemoryAdapter } from "@hbfs-grid/core";

interface Row { id: string; amount: number; status: "ok" | "break" }

const initialRows: Row[] = Array.from({ length: 100_000 }, (_, i) => ({
  id: String(i),
  amount: Math.round(Math.random() * 10_000) / 100,
  status: i % 11 === 0 ? "break" : "ok",
}));

// Module-level stable identity. Recreating `getRowId` in render scope is a deliberate
// useGridApi identity change and would tear the grid down each time.
const getRowId = (row: Row) => row.id;

export const BasicExample = () => {
  // Adapter is constructed *once* and never replaced. The patch button mutates the adapter's
  // internal data and emits patches through its existing live-update subscription — that's the
  // path Phase 2's adapter contract is meant to demonstrate. Recreating the adapter on every
  // patch would destroy the grid and re-fetch, which is the opposite of what this demo shows.
  const [adapter] = useState(() =>
    new InMemoryAdapter<Row>({
      rows: initialRows,
      columns: [
        { id: "id", field: "id", type: "string" },
        { id: "amount", field: "amount", type: "currency", currency: "USD" },
        { id: "status", field: "status", type: "enum", values: ["ok", "break"] },
      ],
      getRowId,
    }),
  );
  // Track the current row array out-of-band so the patch button can splice in a single
  // change without recomputing from a React state copy.
  const rowsRef = useRef<Row[]>([...initialRows]);
  const api = useGridApi<Row>({ adapter, getRowId });

  // Dev-only globals for Playwright. `patchRow(rowId, fieldUpdates)` is the deterministic
  // entry point the hbfs-grid-patches spec uses — it locates the row by id, applies a partial
  // update, and emits patches through the existing adapter subscription. We never expose
  // `rowsRef` directly because tests should drive through a stable contract, not internal state.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as {
      gridApi: typeof api;
      adapter: typeof adapter;
      patchRow: (rowId: string, fieldUpdates: Partial<Row>) => void;
    };
    w.gridApi = api;
    w.adapter = adapter;
    w.patchRow = (rowId, fieldUpdates) => {
      const next = rowsRef.current.slice();
      const idx = next.findIndex((r) => r.id === rowId);
      if (idx === -1) throw new Error(`patchRow: row ${rowId} not found`);
      next[idx] = { ...next[idx]!, ...fieldUpdates };
      rowsRef.current = next;
      adapter.setData(next);
    };
  }, [api, adapter]);

  return (
    <div style={{ height: "100vh", display: "grid", gridTemplateRows: "auto 1fr" }}>
      <button
        type="button"
        onClick={() => {
          const next = rowsRef.current.slice();
          const i = Math.floor(Math.random() * next.length);
          next[i] = { ...next[i]!, amount: Math.round(Math.random() * 10_000) / 100 };
          rowsRef.current = next;
          adapter.setData(next); // emits cell-update / row-update patches over the live subscription
        }}
      >
        Patch random cell
      </button>
      <HBFSGrid api={api} />
    </div>
  );
};
```

```tsx
// main.tsx
import { createRoot } from "react-dom/client";
import { BasicExample } from "./basic";

const container = document.getElementById("app");
if (!container) throw new Error("#app not found");
createRoot(container).render(<BasicExample />);
```

- [ ] **Step 2: Run `bun --cwd apps/examples run dev`** locally — verify the grid renders 100 000 rows, scrolls smoothly, the patch button updates one cell.

- [ ] **Step 3: Commit**

```sh
git add apps/examples
git commit -m "feat(examples): add 100k-row basic HBFSGrid demo with patch button"
```

### Task 20: Playwright CI assertions (no FPS gate)

**Files:**

- Modify: `apps/examples/tests/smoke.spec.ts` (or split into multiple specs)
- Create: `apps/examples/tests/hbfs-grid-virtualization.spec.ts`
- Create: `apps/examples/tests/hbfs-grid-patches.spec.ts`
- Create: `apps/examples/tests/hbfs-grid-a11y.spec.ts`

- [ ] **Step 1: Write tests**

```ts
// hbfs-grid-virtualization.spec.ts
import { expect, test } from "@playwright/test";

test("renders bounded DOM count for 100k rows", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('[role="row"]').first()).toBeVisible();
  const count = await page.locator('[role="row"]').count();
  // header (1) + visible rows (≈ container / rowHeight) + prefetch (50 above + 50 below) ≲ 200.
  expect(count).toBeLessThan(200);
});

test("scrollToRow places the requested row in the viewport", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    (window as unknown as { gridApi: { scrollToRow: (id: string) => unknown } }).gridApi.scrollToRow("50000");
  });
  await expect(page.locator('[role="row"][aria-rowindex="50002"]')).toBeVisible();
});
```

```ts
// hbfs-grid-patches.spec.ts
import { expect, test } from "@playwright/test";

test("a cell-update patch mutates exactly one DOM text node", async ({ page }) => {
  await page.goto("/");
  // Wait for first paint to settle.
  await expect(page.locator('[role="row"]').first()).toBeVisible();

  // Install a MutationObserver that counts characterData mutations within the grid container.
  // `characterData` fires when the retained Text node's nodeValue changes — this is the
  // exact signal of the imperative-DOM-mutator path. childList/subtree mutations would
  // indicate React matched the row (which the test should *not* see for default text cells).
  await page.evaluate(() => {
    const w = window as unknown as {
      __textMutations: number;
      __subtreeMutations: number;
      __observer: MutationObserver;
    };
    w.__textMutations = 0;
    w.__subtreeMutations = 0;
    const root = document.querySelector('[role="grid"]');
    if (!root) throw new Error("grid root not found");
    w.__observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === "characterData") w.__textMutations += 1;
        if (r.type === "childList") w.__subtreeMutations += 1;
      }
    });
    w.__observer.observe(root, { characterData: true, childList: true, subtree: true });
  });

  // Capture the cell content before to assert the change is observable.
  const cell = page.locator('[role="row"][aria-rowindex="2"] [role="gridcell"]').nth(1);
  const before = await cell.textContent();

  // Trigger the patch through the dev-only helper. The helper finds row id "0" (the first
  // dataset row → rendered at aria-rowindex="2") and updates `amount`.
  await page.evaluate(() => {
    (window as unknown as { patchRow: (id: string, f: Record<string, unknown>) => void })
      .patchRow("0", { amount: 9876.54 });
  });

  // Wait for the flush (RAF + microtask). Two animation frames is enough.
  await page.evaluate(
    () => new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    ),
  );

  // Assert: the cell's textContent changed AND exactly one characterData mutation fired AND
  // no subtree mutations (row component did not re-render).
  const after = await cell.textContent();
  expect(after).not.toBe(before);

  const { textMutations, subtreeMutations } = await page.evaluate(() => {
    const w = window as unknown as { __textMutations: number; __subtreeMutations: number };
    return { textMutations: w.__textMutations, subtreeMutations: w.__subtreeMutations };
  });
  expect(textMutations).toBe(1);
  expect(subtreeMutations).toBe(0);
});
```

```ts
// hbfs-grid-a11y.spec.ts
import AxeBuilder from "@axe-core/playwright";

test("grid has zero axe violations on initial render", async ({ page }) => {
  await page.goto("/");
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
```

For the patch and scrollToRow tests, the example app exposes `gridApi`, `adapter`, and the `patchRow(rowId, fieldUpdates)` helper on `window` in dev mode (gated behind `import.meta.env.DEV`). The helper is the only Playwright-visible way to mutate adapter data — it keeps the rows array internal to the example component and prevents test specs from fabricating row payloads.

- [ ] **Step 2: Run `bun run test:browser`** locally

- [ ] **Step 3: Commit**

```sh
git add apps/examples/tests
git commit -m "test(examples): add bounded-DOM, scrollToRow, single-cell-patch, and axe smoke tests"
```

### Task 21: Final review

- [ ] **Step 1: Review `packages/react/src/index.ts`**

No internal helpers exported. Names match `CONTEXT.md` and the public-API scope above.

- [ ] **Step 2: Audit `packages/react/src/styles.css`** for visual opinions

Scan for `color:`, `background-color:`, `border:`, `font-family:`, `font-size:`, `padding:` (beyond what's structurally required). Anything beyond structural geometry is a bug; move it to Phase 6.

- [ ] **Step 3: Audit `packages/react/src` for manual memoization APIs**

```sh
! rg -n "\buseMemo\b|\buseCallback\b|\bReact\.memo\b|\bmemo\(" packages/react/src
```

Expected: no matches. `@hbfs-grid/react` relies on React Compiler and ships compiled output.

- [ ] **Step 4: Verify React Compiler is wired for the library build**

Review `tsdown.config.ts` / `packages/react/package.json` and confirm `bun run build` emits compiler-transformed `packages/react/dist/index.js`. Consumers must not have to configure React Compiler just to receive the compiled `@hbfs-grid/react` package output.

- [ ] **Step 5: Lint, typecheck, test, coverage, build, browser**

```sh
bun run lint
bun run typecheck
bun run test
bun run test:coverage
bun run build
bun run test:browser
```

Expected: all green. Coverage > 80 % on `packages/react/src/**` (the imperative-DOM-mutation paths and the manual scroll handlers reduce what's reachable from happy-dom; the rest is unit-tested).

- [ ] **Step 4: Update `docs/plans/INDEX.md`** — flip Phase 3's status row to `⌛ plan written, implementation underway` (or `☑` after merge).

- [ ] **Step 5: Commit**

```sh
git add packages/react docs/plans/INDEX.md apps/examples
git commit -m "chore(react): finalize phase 3 api"
```

## Exit Criteria

- [ ] `<HBFSGrid adapter={…} columns={…} getRowId={…} />` renders against an `InMemoryAdapter`; `<HBFSGrid api={useGridApi(…)} />` works identically in controlled mode.
- [ ] Vertical virtualization keeps `[role="row"]` count bounded by `(visible viewport / rowHeight) + 2 * prefetchRows + header` even on a 100 000-row dataset.
- [ ] Horizontal column virtualization keeps `[role="gridcell"]` count per row bounded by `(visible main columns + 2 * prefetchColumns + pinned)` regardless of the total number of unpinned columns. Pinned panes (start/end) render in full; the main pane slices via `computeHorizontalWindow` against `viewport.scrollLeft`. Header and body cells of the same column id align horizontally within 1 px.
- [ ] Sticky header stays in place during vertical scroll; pinned columns (left/right) stay in place during horizontal scroll; RTL flips the panes via logical CSS properties.
- [ ] A `cell-update` patch mutates exactly one retained text node for default text cells; React diffing is not triggered for the row component. Verified by both the row-pool unit test and a Playwright spec that uses a `MutationObserver` to count `characterData` and `childList` mutations within the grid root.
- [ ] `useCellValue(rowId, columnId)` re-renders only the calling component on a `cell-update` for that key, never on cell-updates for other keys.
- [ ] Overlay `renderCell` cells re-render on any patch affecting their row (cell-update for any field, row-update, or structural patch). `<Cell>` auto-subscribes via `gridApi.subscribeRow` whenever an overlay `renderCell` is supplied; consumers do not need to call any hooks inside their `renderCell` function. Registered `customRenderers[subtype]` components remain free to use `useCellValue` or `useGridSnapshot` for finer-grained subscriptions.
- [ ] `<HBFSGrid>` cell-render precedence is exactly **overlay `renderCell` → registered `customRenderers[subtype]` → `<DefaultTextCell>`**, asserted by tests.
- [ ] Loading / refreshing / error / empty states render via the configured slot props with structural-only defaults; `aria-busy="true"` during loading and refreshing.
- [ ] ARIA Phase 3 minimum: `role="grid"`, `aria-colcount`, `aria-rowcount` (when known — omitted when adapter declares `totalCount: "none"`), header `aria-rowindex="1"`, body `aria-rowindex=dataIndex + 2`, `aria-colindex` absolute, `aria-sort` reflects `GridState.sort`, single `aria-live` status region announces "N rows loaded" once on first success.
- [ ] `pendingScrollRequest` / `pendingFocusRequest` intents are fulfilled by the shell and acked via `_ackScrollRequest` / `_ackFocusRequest`.
- [ ] DOM event bridges `_notifyRowClick` / `_notifyRowFocus` are called from the shell with DOM-free payloads.
- [ ] `useGridApi` recreates the `GridApi` (calling `destroy()` on the previous instance) when `adapter` / `getRowId` / `columns` / `initialState` identity changes; cleans up on unmount.
- [ ] `@hbfs-grid/react/styles.css` ships structural rules only — no `color`, no `border`, no `font-family` (audit step in Task 21).
- [ ] `apps/examples` renders a 100 000-row in-memory grid against a *stable* `InMemoryAdapter` instance. The "Patch random cell" button calls `adapter.setData(next)` only — it does not recreate the adapter, the grid, or React state for the row set. The cell mutation flows through the existing adapter subscription, exercising the live-patch path end-to-end. `window.gridApi` and `window.adapter` are exposed in dev for Playwright.
- [ ] Playwright asserts bounded DOM, `scrollToRow` correctness, single-cell-patch mutation, sticky pinned columns, and axe smoke pass.
- [ ] No 60fps FPS gate in CI (local-only target; documented in Risks).

## Risks And Mitigations

- **`<HBFSGrid>` Rules-of-Hooks risk when toggling between inline and controlled modes.** Mitigation: `<HBFSGrid>` early-returns into one of two distinct child components (`<HBFSGridInline>` / `<HBFSGridControlled>`), each with a stable hook-call order. Switching at runtime remounts the subtree — acceptable because consumers pick one mode and stick with it.
- **Concurrent-render construction leaks.** React may discard render work while `useGridApi` is transitioning identities. Mitigation: the hook constructs all replacement grids with `enabled: false` (Phase 2 guarantees no I/O effects under that flag — no scheduled fetch, no `adapter.subscribe` call, no scheduler tasks); `useLayoutEffect` calls `api.start()` only for the committed entry. Discarded `createGrid` instances are inert allocations that get GC'd. Tested via a renderHook that triggers a deliberate React abort and asserts `pendingFrameCount` / `pendingTimerCount` are 0 on the committed instance.
- **Cross-field formatter staleness.** An overlay `formatValue(value, row, …)` that reads other row fields would miss patches to those fields under a per-cell subscription. Mitigation: `<DefaultTextCell>` chooses `subscribeRow` whenever the overlay supplies a `formatValue`, falling back to the perf-friendly `subscribeCell` only when the core's value-only `defaultFormatValue` is in use. Tested in Task 11 with the "re-formats on adjacent field patch" and "does NOT re-format value-only cells on adjacent field patch" cases.
- **Row ids with selector-significant characters.** Mitigation: pending-intent fulfilment uses a `Map<rowId, HTMLElement>` populated via row pool `ref` callbacks, not a CSS selector. Quotes, brackets, backslashes, colons in row ids are safe. Tested explicitly in `pending-intents.test.tsx`.
- **Imperative DOM mutation desyncs with React diffing.** Mitigation: default text cells own their own `useLayoutEffect` subscription, mutate a retained `Text` node, and read fresh display text through `getFormattedCellValue`. When React does re-render the row (e.g. scroll moves the row to a different pool slot), the layout effect re-runs and rebinds; the value is read fresh, so there's no possibility of stale text.
- **`subscribeCell` storms from per-cell hooks in registered renderers.** Mitigation: registered renderers opt in to `useCellValue`. Default text cells use the imperative path and never trigger React diffing. Subscriptions per cell are bounded by `(visibleRows × visibleColumns)` ≈ 200, well within React's per-component subscription cost budget.
- **Happy-dom missing `ResizeObserver` / `Element.scrollIntoView`.** Mitigation: stub minimal implementations in a `vitest.setup.ts` only for the React test environment; Playwright runs against real Chromium for the high-fidelity assertions.
- **CSS modules vs plain class names.** Mitigation: plain class names (`.hbfs-grid`, `.hbfs-grid-row`, `.hbfs-grid-cell`, etc.) so the Phase 6 themes package can target them. No CSS Modules anywhere in `@hbfs-grid/react`.
- **60fps regressions invisible without a CI gate.** Mitigation: ship a `bun run perf` local script (deferred — not part of Phase 3 scope) that uses `performance.mark` for manual checking. CI gates on bounded DOM count and patch isolation, which are more stable signals of "we're not accidentally re-rendering the whole grid."
- **Snapshot alignment invariant.** `snapshot.rows`, `snapshot.rowsStartIndex`, and `snapshot.rowIdByIndex` must stay aligned at all times (`rowIdByIndex[i]` belongs to `rows[i]`; absolute index of `rows[i]` is `rowsStartIndex + i`). Phase 2 owns the contract; Phase 3 trusts it. Mitigation: Task 11's row-pool tests assert per-row consistency, and the row-pool only ever reads via `rowIdByIndex[i]` / `rowsStartIndex + i` — never by computing row ids from the row payload.
- **`createRoot` re-entry in tests.** Mitigation: each `renderHook` / `render` call from `@testing-library/react` creates and tears down its own root; we never mount the same root twice in a test.

## Implementation Notes

- React Compiler is applied in the root `tsdown.config.ts` `onSuccess` hook for `packages/react/dist/*.js`, and `@hbfs-grid/react/styles.css` is copied into `dist/styles.css`. The emitted package output imports `react/compiler-runtime`, so consumers do not need to configure the compiler to consume `@hbfs-grid/react`.
- Vitest aliases `@hbfs-grid/core` and `@hbfs-grid/core/testing` to source files so unit and coverage runs do not depend on previously generated `dist` artifacts.
- The examples app keeps a stable `InMemoryAdapter` and `GridApi`; the patch button mutates a currently rendered row so the live-patch path is visibly exercised in the preview while still calling only `adapter.setData(next)`.
- The in-memory adapter skips active-view rematerialization for unfiltered, unsorted flat views during `setData`; sparse updates in the 100k-row demo avoid unnecessary active-view merge work while shaped views still compute view-aware insert/delete/move patches.
