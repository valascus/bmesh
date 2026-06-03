# Phase 4B — React Shell Interactions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add keyboard navigation, pointer selection, range selection, copy-as-TSV, and live announcements to the React shell using the Phase 4A core interaction surface.

**Architecture:** `@hbfs-grid/react` remains structural and design-system-neutral. Interaction state flows through `GridApi`; React owns DOM event handling, focus movement, clipboard writes, and live-region message formatting. Row selection and cell range selection are independent state slots.

**Tech Stack:** React 19, TypeScript strict mode, Vitest + happy-dom for component/unit tests, Playwright + axe for browser/a11y tests.

---

## Required Reading

- `CONTEXT.md`
- `docs/adr/0001-headless-core-with-framework-shells.md`
- `docs/adr/0004-renderer-mode-abstraction.md`
- `docs/adr/0005-structural-css-with-separate-themes-package.md`
- `docs/adr/0009-cell-display-pipeline-format-value-and-render-cell.md`
- `docs/plans/2026-05-16-phase-04a-core-interaction-surface.md`
- `docs/plans/2026-05-15-phase-03-react-shell-base-rendering.md`

## File Structure

- Create: `packages/react/src/interactions/visible-cell-navigation.ts`
- Create: `packages/react/src/interactions/selection-reducer.ts`
- Create: `packages/react/src/interactions/copy-tsv.ts`
- Create: `packages/react/src/interactions/live-announcements.ts`
- Create: `packages/react/src/interactions/use-grid-interactions.ts`
- Modify: `packages/react/src/components/grid-view.tsx`
- Modify: `packages/react/src/components/viewport.tsx`
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/components/cell.tsx`
- Modify: `packages/react/src/components/default-text-cell.tsx`
- Modify: `packages/react/src/aria/aria-attrs.ts`
- Modify: `packages/react/src/styles.css` only for structural focus/range hooks, with no visual colors/borders/fonts.
- Add tests beside each new module.
- Modify/add Playwright tests under `apps/examples/tests`.

## Interaction Contract

- Focus can land on every visible cell, including non-copyable actions cells.
- Copy skips hidden columns and preserves visible order: pinned start, main, pinned end.
- Non-copyable cells produce an empty TSV field so rectangular shape is preserved.
- Copy uses `gridApi.getFormattedCellValue(rowId, columnId)`.
- Values are sanitized by replacing `\t`, `\n`, and `\r\n` with a single space. TSV output does not quote values.
- TSV rows are joined with `\r\n` for Windows Excel clipboard compatibility.
- Copy across unloaded rows is blocked and announces: `Cannot copy across unloaded rows. Scroll to load them first.`
- Row selection and range selection coexist.
- `Esc` clears range selection first, then row selection.
- Cell pointer down followed by pointer up without crossing a 3px drag threshold commits a 1x1 range.
- Pointer down on an interactive descendant such as `button`, `a`, `input`, `textarea`, `select`, or `[role="button"]` does not start a range.
- Touch interaction is deferred.

## Implementation Tasks

### Task 1: Visible Cell Navigation Helpers

**Files:**
- Create: `packages/react/src/interactions/visible-cell-navigation.ts`
- Create: `packages/react/src/interactions/visible-cell-navigation.test.ts`

- [ ] Implement helpers to flatten `snapshot.columnLayout.visibleStart`, `visibleMain`, and `visibleEnd` into visible column ids.
- [ ] Implement movement for Arrow keys, Home/End, Ctrl+Home/Ctrl+End, PageUp/PageDown based on visible rows and visible columns.
- [ ] Return target `{ rowId, columnId }` without touching DOM.
- [ ] Test pinned/main/end order, hidden columns skipped, first/last bounds, and page movement based on viewport row count.
- [ ] Run `bun run test packages/react/src/interactions/visible-cell-navigation.test.ts`.
- [ ] Commit with `feat(react): add visible cell navigation helpers`.

### Task 2: Selection Reducer For Keyboard And Pointer Inputs

**Files:**
- Create: `packages/react/src/interactions/selection-reducer.ts`
- Create: `packages/react/src/interactions/selection-reducer.test.ts`

- [ ] Implement pure helpers for row click replace, Ctrl/Meta toggle, Shift-click row range from anchor, range start, range extend, and range clear.
- [ ] Keep row selection and `selection.ranges` independent unless the specific action is `Esc`.
- [ ] Preserve explicit selection as `Set<string>` at runtime.
- [ ] Use `selection.rowAnchorId` from Phase 4A for Shift-click row range behavior; do not keep row anchor only in React component state.
- [ ] Test replace, toggle, shift row range, shift-arrow range extension, and Esc precedence.
- [ ] Run `bun run test packages/react/src/interactions/selection-reducer.test.ts`.
- [ ] Commit with `feat(react): add selection reducer helpers`.

### Task 3: Copy-As-TSV Helper

**Files:**
- Create: `packages/react/src/interactions/copy-tsv.ts`
- Create: `packages/react/src/interactions/copy-tsv.test.ts`

- [ ] Implement `buildTsvForRange({ api, snapshot, range })`.
- [ ] Resolve row ids from `snapshot.rowIdByIndex` and `snapshot.rowsStartIndex`; return a blocked result if any row in the range is not loaded.
- [ ] Resolve columns from visible start/main/end order.
- [ ] For copyable columns call `api.getFormattedCellValue(rowId, columnId)`.
- [ ] For non-copyable columns emit an empty field.
- [ ] Sanitize tabs and line breaks to spaces.
- [ ] Join rows with `\r\n`.
- [ ] Test number/currency/date formatted values, view-only custom copyable columns, actions columns, pinned order, hidden columns, and unloaded gaps.
- [ ] Test that copied output uses `\r\n` between rows.
- [ ] Run `bun run test packages/react/src/interactions/copy-tsv.test.ts`.
- [ ] Commit with `feat(react): build copy as tsv output`.

### Task 4: Live Announcement Formatter

**Files:**
- Create: `packages/react/src/interactions/live-announcements.ts`
- Create: `packages/react/src/interactions/live-announcements.test.ts`
- Modify: `packages/react/src/components/grid-view.tsx`

- [ ] Implement message formatting for loading, loaded row count, sort changed, selected row count, range selected, copied cells, and blocked copy.
- [ ] Read message overrides from the existing `messages` map exposed through `FormatContext`/grid options.
- [ ] Subscribe to `gridApi.events.sortChange` and `selectionChange` in `GridView`.
- [ ] Debounce rapid-fire announcements by 250ms so held Shift+Arrow updates announce only the final settled range/selection state.
- [ ] Keep the existing `role="status"` live region.
- [ ] Test default strings, message override lookup, and debounce behavior.
- [ ] Run `bun run test packages/react/src/interactions/live-announcements.test.ts packages/react/src/components/grid-view.test.tsx`.
- [ ] Commit with `feat(react): announce grid interaction changes`.

### Task 5: Wire Keyboard Handling Into The Viewport

**Files:**
- Create: `packages/react/src/interactions/use-grid-interactions.ts`
- Modify: `packages/react/src/components/viewport.tsx`
- Modify: `packages/react/src/components/grid-view.tsx`
- Add tests: `packages/react/src/interactions/use-grid-interactions.test.tsx`

- [ ] Attach one tab stop to the scroll viewport.
- [ ] On arrow/home/end/page keys, compute the next cell and call `api.focusCell`.
- [ ] On Shift+arrows, update range selection through `api.setSelection`.
- [ ] On Ctrl/Cmd+A, select loaded rows explicitly for Phase 4B; all-matching promotion remains Phase 12.
- [ ] On Ctrl/Cmd+C, build TSV and write via `navigator.clipboard.writeText` when available; fall back to preventing default only when clipboard is unavailable in tests.
- [ ] On Esc, clear range first, then row selection.
- [ ] Test key handling with mocked `GridApi`.
- [ ] Run `bun run test packages/react/src/interactions/use-grid-interactions.test.tsx`.
- [ ] Commit with `feat(react): wire keyboard grid interactions`.

### Task 6: Cell-Level DOM Markers And ARIA

**Files:**
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/components/cell.tsx`
- Modify: `packages/react/src/components/default-text-cell.tsx`
- Modify: `packages/react/src/aria/aria-attrs.ts`
- Modify tests for row/cell rendering.

- [ ] Rename the existing `data-row-id` row marker to `data-hbfs-grid-row-id="<rowId>"`.
- [ ] Add `data-hbfs-grid-column-id="<columnId>"` to every cell, including default text cells.
- [ ] Add ARIA selected/focused attributes derived from `snapshot.selection` and `snapshot.focusedCell`.
- [ ] Add structural class hooks for focused, selected, and range-selected cells without colors or borders.
- [ ] Ensure ARIA attributes and structural class hooks update correctly on recycled row-pool DOM nodes when selection/focus changes. Use the row-pool's existing mutation/recycling path rather than relying on stale attributes from a previous row occupying the same pool slot.
- [ ] Test row and cell data attributes and ARIA attributes. Select cells in Playwright with `[data-hbfs-grid-row-id="r1"] [data-hbfs-grid-column-id="amount"]`, not a combined row/column string.
- [ ] Run `bun run test packages/react/src/components/row-pool.test.tsx packages/react/src/components/cell.test.tsx packages/react/src/components/default-text-cell.test.tsx`.
- [ ] Commit with `feat(react): mark interactive rows and cells`.

### Task 7: Pointer Selection

**Files:**
- Modify: `packages/react/src/components/row-pool.tsx`
- Modify: `packages/react/src/components/cell.tsx`
- Modify: `packages/react/src/interactions/use-grid-interactions.ts`
- Add tests for pointer behavior.

- [ ] Row click replaces row selection.
- [ ] Ctrl/Meta row click toggles row selection.
- [ ] Shift row click extends row selection from anchor.
- [ ] Cell pointer down starts a pending range unless the target is an interactive descendant.
- [ ] Movement beyond 3px starts drag range updates.
- [ ] Pointer up commits either the dragged range or a 1x1 range in `api.setSelection`.
- [ ] Test pointer selection in happy-dom where possible.
- [ ] Commit with `feat(react): add pointer selection interactions`.

### Task 8: Browser And A11y Coverage

**Files:**
- Modify/Create: `apps/examples/tests/hbfs-grid-interactions.spec.ts`
- Modify/Create: `apps/examples/tests/hbfs-grid-copy.spec.ts`
- Modify: `apps/examples/tests/hbfs-grid-a11y.spec.ts`

- [ ] Add Playwright coverage for arrow navigation, Home/End, PageUp/PageDown, Shift+arrows, Ctrl/Cmd+A, Esc, row click, Ctrl/Meta-click, Shift-click, drag range, and copy TSV.
- [ ] Add an axe check after a focused cell and range selection are present.
- [ ] Ensure selectors use `data-hbfs-grid-row-id` and `data-hbfs-grid-column-id`, not class names.
- [ ] Run `bun run test:browser`.
- [ ] Commit with `test(react): cover grid interactions in browser`.

## Exit Criteria

- `bun run lint`
- `bun run typecheck`
- `bun run test packages/react/src`
- `bun run test:browser`
- `bun run build`
- Manual smoke in `apps/examples`: keyboard navigation, range selection, and Ctrl/Cmd+C all work on the 100k-row grid.
