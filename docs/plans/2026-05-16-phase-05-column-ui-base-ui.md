# Phase 5 — Column UI And BaseUI Defaults Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add column sorting, resize, reorder, visibility, pinning, autosize, and accessible default column menus while keeping `@hbfs-grid/react` as a neutral shell and putting BaseUI-backed defaults in `@hbfs-grid/base-ui`.

**Architecture:** `@hbfs-grid/react` owns structural header extension points and mutation hooks, but no BaseUI dependency. `@hbfs-grid/base-ui` depends on `@hbfs-grid/react` plus `@base-ui/react` and provides default menu/header controls. Every UI affordance mutates state through `GridApi` and re-renders from snapshots.

**Tech Stack:** React 19, TypeScript strict mode, BaseUI in `@hbfs-grid/base-ui`, Vitest + happy-dom, Playwright browser tests.

---

## Required Reading

- `CONTEXT.md`
- `docs/adr/0005-structural-css-with-separate-themes-package.md`
- `docs/adr/0008-column-ownership-schema-vs-view.md`
- `docs/adr/0009-cell-display-pipeline-format-value-and-render-cell.md`
- `docs/plans/2026-05-16-phase-04a-core-interaction-surface.md`
- `docs/plans/2026-05-16-phase-04b-react-shell-interactions.md`

## File Structure

`@hbfs-grid/react` shell changes:

- Modify: `packages/react/src/types/hbfs-grid-props.ts`
- Modify: `packages/react/src/types/react-column-overlay.ts`
- Modify: `packages/react/src/components/header.tsx`
- Create: `packages/react/src/components/header-cell.tsx`
- Create: `packages/react/src/column-ui/column-actions.ts`
- Create: `packages/react/src/column-ui/resize.ts`
- Create: `packages/react/src/column-ui/reorder.ts`
- Create: `packages/react/src/column-ui/autosize.ts`
- Modify: `packages/react/src/index.ts`
- Modify: `packages/react/src/styles.css`

New package:

- Create: `packages/base-ui/package.json`
- Create: `packages/base-ui/tsconfig.json`
- Create: `packages/base-ui/README.md`
- Create: `packages/base-ui/src/index.ts`
- Create: `packages/base-ui/src/column-menu.tsx`
- Create: `packages/base-ui/src/column-header-controls.tsx`

Workspace:

- Modify: `tsconfig.json` to reference `./packages/base-ui`
- Modify: `apps/examples/package.json`
- Modify: `apps/examples/src/basic.tsx`
- Modify: `bun.lock`

## Package Boundary

- `@hbfs-grid/react` must not list `@base-ui/react` in `dependencies`, `peerDependencies`, or `peerDependenciesMeta`.
- `@hbfs-grid/base-ui` lists:
  - `@hbfs-grid/react` as `workspace:*` dependency
  - `@hbfs-grid/core` as `workspace:*` dependency
  - `@base-ui/react` as a peer dependency
  - `react` and `react-dom` as peer dependencies
- `@hbfs-grid/base-ui` exports components only; it does not ship visual theme CSS beyond structural hooks required by BaseUI positioning.

## UX Rules

- Sort click cycles asc -> desc -> unsorted.
- Shift-click adds/advances/removes multi-sort using `cycleSort`.
- Unsorted state for the last sorted column is allowed.
- Resize min width: 40px.
- Resize max width: 1000px.
- Double-click autosize samples header plus first 50 visible rows and stops after 200ms.
- Drag reorder is constrained to the column's current pin zone.
- Cross-zone movement happens via menu actions: pin start, pin end, unpin.
- Hidden pinned columns retain pinning and restore it when unhidden.
- Hiding the last visible column is blocked by core validation and disabled in default UI.
- Drag reorder uses pointer events and a visible drop indicator; do not use HTML5 drag-and-drop.
- Ignored cross-zone drops announce: `Cannot drop here. Use the column menu to change pinning.`
- When the resize handle has focus, ArrowLeft and ArrowRight shrink/grow by 10px, Shift+ArrowLeft and Shift+ArrowRight shrink/grow by 50px, clamped to 40-1000px.
- BaseUI menu labels come from a messages reader prop supplied by the React header slot context; default English labels are fallbacks only.
- Verify the `@hbfs-grid/base-ui` package only bundles the imported BaseUI surfaces.

## Implementation Tasks

### Task 1: Create `@hbfs-grid/base-ui` Package Skeleton

**Files:**
- Create: `packages/base-ui/package.json`
- Create: `packages/base-ui/tsconfig.json`
- Create: `packages/base-ui/README.md`
- Create: `packages/base-ui/src/index.ts`
- Modify: `tsconfig.json`
- Run: `bun install`

- [ ] Add the package with `name: "@hbfs-grid/base-ui"`, `type: "module"`, build script `cd ../.. && HBFS_GRID_TSDOWN_PACKAGE=base-ui bun run build:packages`, and exports for `"."`.
- [ ] Add peer dependencies for `@base-ui/react`, `react`, and `react-dom`.
- [ ] Add `@hbfs-grid/react` and `@hbfs-grid/core` as `workspace:*` dependencies immediately.
- [ ] Add the root TypeScript project reference.
- [ ] Run `bun install`.
- [ ] Run `bun run typecheck`.
- [ ] Commit with `chore: add base-ui package skeleton`.

### Task 2: Expose Header Extension Points In `@hbfs-grid/react`

**Files:**
- Modify: `packages/react/src/types/hbfs-grid-props.ts`
- Create: `packages/react/src/components/header-cell.tsx`
- Modify: `packages/react/src/components/header.tsx`
- Modify: `packages/react/src/index.ts`
- Add tests: `packages/react/src/components/header-cell.test.tsx`

- [ ] Add slot props for rendering header controls without coupling to BaseUI, including a messages reader for default menu labels.
- [ ] Extract current header-cell markup into `HeaderCell`.
- [ ] `HeaderCell` receives `column`, `ariaColIndex`, `sortDirection`, `sortIndex`, width, and action callbacks.
- [ ] Preserve current structural markup when no custom/default controls are provided.
- [ ] Export public types needed by `@hbfs-grid/base-ui`.
- [ ] Run `bun run test packages/react/src/components/header.test.tsx packages/react/src/components/header-cell.test.tsx`.
- [ ] Commit with `feat(react): expose column header extension points`.

### Task 3: Add Column Action Helpers

**Files:**
- Create: `packages/react/src/column-ui/column-actions.ts`
- Create: `packages/react/src/column-ui/column-actions.test.ts`
- Modify: `packages/react/src/index.ts`

- [ ] Implement helpers that call `GridApi` for sort cycle, clear sort for a column, clear all sorts, pin start, pin end, unpin, hide, set width, and autosize result application.
- [ ] When hiding a column referenced by `snapshot.focusedCell.columnId`, clear focus or move focus to the next visible column.
- [ ] Use `cycleSort` from `@hbfs-grid/core`; do not duplicate sort-cycle logic.
- [ ] Return typed `AdapterResult<void>` from helpers that call `GridApi`.
- [ ] Test helper calls against a mocked `GridApi`.
- [ ] Run `bun run test packages/react/src/column-ui/column-actions.test.ts`.
- [ ] Commit with `feat(react): add column action helpers`.

### Task 4: Resize Handles

**Files:**
- Create: `packages/react/src/column-ui/resize.ts`
- Create: `packages/react/src/column-ui/resize.test.ts`
- Modify: `packages/react/src/components/header-cell.tsx`
- Modify: `packages/react/src/styles.css`

- [ ] Implement pointer resize state that clamps widths to 40-1000px.
- [ ] Commit width changes through `api.setColumnWidth`.
- [ ] Add keyboard-accessible resize on the focused resize handle: ArrowLeft/ArrowRight change by 10px and Shift+ArrowLeft/Shift+ArrowRight change by 50px.
- [ ] Keep header menu resize actions as an additional accessible path.
- [ ] Add structural CSS hooks for resize handles without visual styling.
- [ ] Test clamp math and API calls.
- [ ] Run `bun run test packages/react/src/column-ui/resize.test.ts packages/react/src/components/header-cell.test.tsx`.
- [ ] Commit with `feat(react): add column resize handles`.

### Task 5: Autosize Columns

**Files:**
- Create: `packages/react/src/column-ui/autosize.ts`
- Create: `packages/react/src/column-ui/autosize.test.ts`
- Modify: `packages/react/src/components/header-cell.tsx`

- [ ] Measure header text plus rendered cells for the target column.
- [ ] Sample at most the first 50 visible rows.
- [ ] Stop measuring after 200ms and use the best width observed.
- [ ] Clamp result to 40-1000px.
- [ ] Apply through `api.setColumnWidth`.
- [ ] Test width calculation with fake DOM measurement functions.
- [ ] Run `bun run test packages/react/src/column-ui/autosize.test.ts`.
- [ ] Commit with `feat(react): autosize columns from visible cells`.

### Task 6: Reorder Within Pin Zones

**Files:**
- Create: `packages/react/src/column-ui/reorder.ts`
- Create: `packages/react/src/column-ui/reorder.test.ts`
- Modify: `packages/react/src/components/header.tsx`
- Modify: `packages/react/src/components/header-cell.tsx`

- [ ] Implement pointer-event drag reorder with a visible drop indicator. Do not use HTML5 drag-and-drop.
- [ ] Only reorder columns within the same `visibleStart`, `visibleMain`, or `visibleEnd` zone.
- [ ] Commit new order through `api.setColumnOrder`.
- [ ] Ignore cross-zone drops and announce `Cannot drop here. Use the column menu to change pinning.`
- [ ] Test start/main/end reorder and cross-zone rejection.
- [ ] Run `bun run test packages/react/src/column-ui/reorder.test.ts packages/react/src/components/header.test.tsx`.
- [ ] Commit with `feat(react): reorder columns within pin zones`.

### Task 7: BaseUI Column Menu Defaults

**Files:**
- Create: `packages/base-ui/src/column-menu.tsx`
- Create: `packages/base-ui/src/column-header-controls.tsx`
- Modify: `packages/base-ui/src/index.ts`
- Add tests: `packages/base-ui/src/column-menu.test.tsx`

- [ ] Build a default column menu using BaseUI primitives.
- [ ] Menu actions: sort ascending, sort descending, clear column sort, clear all sorts, pin start, pin end, unpin, hide, autosize.
- [ ] Read menu labels through the messages reader prop; ship default English fallbacks from `@hbfs-grid/base-ui`.
- [ ] Disable hide when the core validation would reject hiding the last visible column.
- [ ] Test hide on the currently focused column and assert focus is cleared or moved according to the React column-action helper.
- [ ] Display multi-sort sequence number when present.
- [ ] Export a default header controls component that plugs into `@hbfs-grid/react` header slots.
- [ ] Run `bun run test packages/base-ui/src/column-menu.test.tsx`.
- [ ] Commit with `feat(base-ui): add default column menu`.

### Task 8: Wire Defaults Into Examples

**Files:**
- Modify: `apps/examples/package.json`
- Modify: `apps/examples/src/basic.tsx`
- Modify: `apps/examples/tests/hbfs-grid-sticky-pinned.spec.ts`
- Create: `apps/examples/tests/hbfs-grid-column-ui.spec.ts`

- [ ] Add `@hbfs-grid/base-ui` to the examples app.
- [ ] Use the default BaseUI header controls in the example grid.
- [ ] Add Playwright tests for sort click cycle, Shift-click multi-sort, resize, autosize, reorder within current zone, pin/unpin through menu, hide, and blocked hide-last-column.
- [ ] Keep tests selecting controls by accessible role/name or stable `data-hbfs-grid-*` attributes.
- [ ] Run `bun run test:browser`.
- [ ] Commit with `test(examples): cover column ui defaults`.

### Task 9: Package Boundary Verification

**Files:**
- Modify as needed based on verification output.

- [ ] Run `rg '@base-ui/react' packages/react || true` and confirm it returns no matches.
- [ ] Run `rg '@base-ui/react' packages/base-ui` and confirm matches are limited to package metadata and source files that import the BaseUI primitives used by the default column menu/header controls.
- [ ] Inspect the built `packages/base-ui/dist` output and confirm it imports only the BaseUI modules actually used by the column menu/header controls.
- [ ] Run `bun run lint`.
- [ ] Run `bun run typecheck`.
- [ ] Run `bun run test packages/react/src packages/base-ui/src`.
- [ ] Run `bun run build`.
- [ ] Commit with `chore: verify column ui package boundary`.

## Exit Criteria

- `@hbfs-grid/react` has no BaseUI dependency or peer dependency.
- `@hbfs-grid/base-ui` exists and owns BaseUI-backed defaults.
- Header controls work without holding authoritative column state in React-only refs.
- Column mutations round-trip through `GridApi` and survive `getState`/`applyState`.
- `bun run lint`
- `bun run typecheck`
- `bun run test packages/react/src packages/base-ui/src`
- `bun run test:browser`
- `bun run build`
