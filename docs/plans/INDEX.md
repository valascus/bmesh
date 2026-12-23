# bmesh v1 Implementation Roadmap

> **For agentic workers:** This is an INDEX of phase plans, not a single executable plan. Each phase has (or will have) its own detailed plan file at `docs/plans/YYYY-MM-DD-phase-NN-<slug>.md`. Use **superpowers:writing-plans** to draft the next phase's detailed plan when ready. Use **superpowers:subagent-driven-development** or **superpowers:executing-plans** to execute a phase.

**Goal:** Ship `bmesh` v1 — a finance-ready, framework-agnostic data grid with React shell, in 22 phases, ending at a first `0.1.0` public release.

**Architecture authority:** `CONTEXT.md` (glossary) + `docs/adr/0001..0014` (load-bearing decisions). Every phase below must respect those.

**Tech stack:** TypeScript (strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`), Bun (workspaces + package/script runner), Vitest (unit tests), tsdown (build), oxlint (lint), oxfmt (format), Playwright (browser tests), Changesets (release), GitHub Actions (CI). React 19 for the shell. BaseUI-backed menu/dialog primitives ship from optional `@bmesh/base-ui`, not from `@bmesh/react`. ExcelJS (peer-dep) for `@bmesh/export-excel`.

---

> **Phases 10–22 design authority (2026-06-02).** The scope, decisions, and cross-cutting "Task-0" contracts for phases 10–22 are consolidated in [`2026-06-02-phases-10-22-design.md`](./2026-06-02-phases-10-22-design.md), backed by **ADR-0011** (state/selection), **ADR-0012** (i18n catalog), **ADR-0013** (adapter family), **ADR-0014** (render composition), plus amendments to ADR-0006 and ADR-0007. Notable roster change: the adapters are now `@bmesh/adapter-kit` + `@bmesh/adapter-rest` + `@bmesh/adapter-devextreme-datasource-loader` (~11 published packages; `@bmesh/adapter-devextreme-odata` deferred to v2), and a **Release-foundation** mini-phase precedes Phase 21. Read the design spec before drafting any phase 10–22 plan; the per-phase scopes below are the high-level index, the spec is the deepening authority.

## Conventions for phase plans

- **One phase per file.** Filename: `2026-MM-DD-phase-NN-<slug>.md`.
- **Each phase plan opens with the writing-plans header** (Goal / Architecture / Tech Stack / "REQUIRED SUB-SKILL" pointer).
- **Tasks are bite-sized** (2–5 minutes each, TDD: test → run-fail → impl → run-pass → commit).
- **No placeholders.** Every code step shows actual code. No "TODO: add error handling."
- **DRY, YAGNI, TDD, frequent commits.** Each task ends with a `git commit` step.
- **Status legend** (used in this INDEX):
  - ☐ — not started
  - ⌛ — plan written, implementation underway
  - ☑ — plan written, implementation complete & merged

## Status tracking

| #   | Phase                                                                   | Plan written | Impl complete |
| --- | ----------------------------------------------------------------------- | ------------ | ------------- |
| 0   | Bootstrap                                                               | - [x]        | - [ ]         |
| 1   | Core types + InMemoryAdapter                                            | - [x]        | - [ ]         |
| 2   | Core grid runtime                                                       | - [x]        | - [x]         |
| 3   | React shell — base rendering                                            | - [x]        | - [x]         |
| 4A  | Core interaction surface                                                | - [x]        | - [ ]         |
| 4B  | React shell — interactions                                              | - [x]        | - [ ]         |
| 5   | Column UI + BaseUI defaults                                             | - [x]        | - [ ]         |
| 6   | Themes                                                                  | - [x]        | - [ ]         |
| 7   | Filtering UI                                                            | - [x]        | - [x]         |
| 8   | Grouping + pinned summary rows                                          | - [x]        | - [x]         |
| 9   | Detail rows                                                             | - [x]        | - [x]         |
| 10  | Conditional formatting                                                  | - [x]        | - [x]         |
| 11  | Actions + context menu + bulk toolbar                                   | - [x]        | - [x]         |
| 12  | Select-all-across-pages                                                 | - [x]        | - [x]         |
| 13  | Live updates                                                            | - [x]        | - [x]         |
| 14  | State persistence + URL sync                                            | - [x]        | - [x]         |
| 15  | Export + print                                                          | - [x]        | - [x]         |
| 16  | Adapter kit + REST adapter                                              | - [x]        | - [ ]         |
| 17  | DevExtreme DataSourceLoader adapter                                     | - [x]        | - [ ]         |
| 18  | Finance helpers                                                           | - [x]        | - [x]         |
| 19  | Multi-grid                                                              | - [x]        | - [x]         |
| 20  | i18n bridge                                                             | - [x]        | - [ ]         |
| —   | Release foundation (pre-21: npm scope lock + trusted-publish bootstrap) | - [x]        | - [ ]         |
| 21  | Docs site + examples                                                    | - [x]        | - [x]         |
| 22  | Release prep                                                            | - [x]        | - [ ]         |

---

## bmesh v2 (finance workspace) — phases

**Authority:** [`2026-12-21-bmesh-finance-workspace-master-plan.md`](./2026-12-21-bmesh-finance-workspace-master-plan.md) (council FINAL). Phase plans use `YYYY-MM-DD-phase-v2-NN-<slug>.md`, record subagent model/effort and numbered deviations, and are executed on branch `feat/v2-execution`.

<<<<<<< HEAD
| #       | Phase                                  | Plan                                                                      | Status                                                          |
| ------- | -------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| P0      | Baseline, diagnostics, lifecycle       | [phase-v2-00](./2026-12-21-phase-v2-00-baseline-diagnostics-lifecycle.md) | ☑ landed                                                        |
| P1      | Core decomposition and seams           | [phase-v2-01](./2026-12-21-phase-v2-01-core-decomposition.md)             | ☑ landed (2 gate items open, see Results)                       |
| P6      | Server adapter parity                   | [phase-v2-06](./2026-12-21-phase-v2-06-server-adapter.md)                  | ☑ landed                                                        |
| P3      | Fetch policy, scheduler                | [phase-v2-03](./2026-12-21-phase-v2-03-fetch-policy-scheduler.md)         | ☑ landed                                                        |
| P2      | Render layer, composition, interaction | [phase-v2-02](./2026-12-21-phase-v2-02-render-layer.md)                   | ☑ landed                                                        |
| P4      | Group tree                             | [phase-v2-04](./2026-12-21-phase-v2-04-group-tree.md)                     | ☑ landed                                                        |
| P5      | Selection                              | [phase-v2-05](./2026-12-21-phase-v2-05-selection.md)                      | ⌛ (a), (b), (c) landed; (d) checkbox column open               |
| P7      | Query surface                          | [phase-v2-07](./2026-12-21-phase-v2-07-query-surface.md)                  | ⌛ all streams landed; its gate closes with the Items page (P9) |
| P8      | Views, linking, live, output           | [phase-v2-08](./2026-12-21-phase-v2-08-views-linking-live-output.md)      | ⌛ all streams landed; its gate is open: PF-PATCH               |
| P9      | Reference pages                        | [phase-v2-09](./2026-12-21-phase-v2-09-reference-pages.md)                | ⌛ (b0) landed                                                  |
| P10–P11 | an app migration                    | see master plan §11                                                       | out of scope (owner, 2026-12-22)                                |
| P12     | Editing                                | [phase-v2-12](./2026-12-21-phase-v2-12-editing.md)                        | ⌛ (p0), (a) landed                                             |
=======
| #       | Phase                                  | Plan                                                                      | Status                                                                            |
| ------- | -------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| P0      | Baseline, diagnostics, lifecycle       | [phase-v2-00](./2026-12-21-phase-v2-00-baseline-diagnostics-lifecycle.md) | ☑ landed                                                                          |
| P1      | Core decomposition and seams           | [phase-v2-01](./2026-12-21-phase-v2-01-core-decomposition.md)             | ☑ landed (2 gate items open, see Results)                                         |
| P6      | Server adapter parity                   | [phase-v2-06](./2026-12-21-phase-v2-06-server-adapter.md)                  | ☑ landed                                                                          |
| P3      | Fetch policy, scheduler                | [phase-v2-03](./2026-12-21-phase-v2-03-fetch-policy-scheduler.md)         | ☑ landed                                                                          |
| P2      | Render layer, composition, interaction | [phase-v2-02](./2026-12-21-phase-v2-02-render-layer.md)                   | ☑ landed                                                                          |
| P4      | Group tree                             | [phase-v2-04](./2026-12-21-phase-v2-04-group-tree.md)                     | ☑ landed                                                                          |
| P5      | Selection                              | [phase-v2-05](./2026-12-21-phase-v2-05-selection.md)                      | ☑ landed, gate passed                                                             |
| P7      | Query surface                          | [phase-v2-07](./2026-12-21-phase-v2-07-query-surface.md)                  | ⌛ all streams landed; its gate closes with the Items page (P9)                   |
| P8      | Views, linking, live, output           | [phase-v2-08](./2026-12-21-phase-v2-08-views-linking-live-output.md)      | ⌛ all streams landed; its gate is open: PF-PATCH, open row, range drag, ADR-0023 |
| P9      | Reference pages                        | [phase-v2-09](./2026-12-21-phase-v2-09-reference-pages.md)                | ⌛ (b0) landed                                                                    |
| P10–P11 | an app migration                    | see master plan §11                                                       | out of scope (owner, 2026-12-22)                                                  |
| P12     | Editing                                | [phase-v2-12](./2026-12-21-phase-v2-12-editing.md)                        | ⌛ (p0), (a) landed                                                               |
>>>>>>> feat/v2-execution

---

## Phase 0 — Bootstrap

**Status:** ⌛ plan written · **Plan file:** [2026-05-15-phase-00-bootstrap.md](./2026-05-15-phase-00-bootstrap.md)

**Scope.** Stand up the monorepo: Bun workspaces glob, root `package.json`, shared `tsconfig.base.json`, `tsdown` config skeleton, `oxlint`/`oxfmt` configs, Vitest setup with happy-dom available for future DOM tests, Playwright skeleton, GitHub Actions workflow (lint+test+build on PR), Changesets initialized, README at root, `LICENSE` (MIT), empty `packages/*` directories for the named v1 packages, `apps/docs` + `apps/examples` skeletons. No grid code.

**Packages touched.** Workspace root + package skeletons (no code yet) for: `core`, `react`, `themes`, `multi-grid`, `finance`, `export-excel`, `adapter-rest`, `adapter-devextreme`, `i18n-i18next`. Plus `apps/docs`, `apps/examples`.

**Prerequisites.** None.

**Exit criteria.** `bun install` succeeds. `bun run lint` passes (against empty source). `bun run test` runs Vitest and passes. `bun run build` exits successfully (no-op). CI green on a trivial PR. `bun run changeset` runs and prompts.

**Deliverables.** A working monorepo skeleton you can clone, install, lint, test, build, and CI. First commit on `main`.

**Relevant ADRs/Context.** ADR-0001 (headless core + shells). Tooling stack decisions Q19, Q20 (license/dist).

---

## Phase 1 — Core types + InMemoryAdapter

**Status:** ⌛ plan written · **Plan file:** [2026-05-15-phase-01-core-types-in-memory-adapter.md](./2026-05-15-phase-01-core-types-in-memory-adapter.md)

**Scope.** Implement every TypeScript type from CONTEXT.md inside `@bmesh/core`: `Adapter<TRow>`, `AdapterCapabilities`, `Query<TRow>`, `Range`, `FilterExpr<TRow>`, `Predicate`, `Operator`, `SortClause<TRow>`, `GroupClause<TRow>`, `AggregationClause<TRow>`, `ColumnDef<TRow>` discriminated union, `Patch<TRow>` union, `GridError`, `GridState`, `Selection<TRow>`, `Action`. Then build `InMemoryAdapter<TRow>` against those types — a reference implementation passing every contract test (filter operators per column type, multi-sort, server-side-style grouping done locally, aggregations, pagination in both offset and cursor modes, capability declaration, totalCount precision, optional `subscribe` with granular synthetic patches when `setData` is called, optional `exportRows` to CSV string). `Match` and `MatchSet` belong to `@bmesh/multi-grid`, not core.

**Packages touched.** `@bmesh/core` only.

**Prerequisites.** Phase 0.

**Exit criteria.** All adapter-contract types compile under strict mode. `InMemoryAdapter` has unit-test coverage for: every operator × every column type combination, multi-sort with nulls handling, group rollup with aggregations, offset and cursor pagination round-trips, capability gating, `subscribe` emits correct patch sequences on `setData`. No DOM, no React. Coverage > 90% on `core/src/in-memory-adapter`.

**Deliverables.** `@bmesh/core` ships a typed `Adapter` contract + a tested `InMemoryAdapter`. Anyone else can write a new adapter against these types alone.

**Relevant ADRs/Context.** ADR-0002 (pull-model adapter, capability negotiation). CONTEXT.md sections on Adapter, Capability, Query, Range, Filter Expression, Predicate, Operator, Selection.

---

## Phase 2 — Core grid runtime

**Status:** ☑ plan written, implementation complete · **Plan file:** [2026-05-15-phase-02-core-grid-runtime.md](./2026-05-15-phase-02-core-grid-runtime.md)

**Scope.** `createGrid({ adapter, columns, ... }) → GridApi`. Implements: query orchestration (debounce/coalesce filter/sort changes; auto-abort superseded queries via `AbortController`), row cache keyed by `(query-hash, range)`, request keying that drops stale responses, error reduction into typed state machine, viewport math (which rows are visible given scroll position + row height), fine-grained pub/sub keyed by `(rowId, field)` for cell subscribers + grid-level subscribers via `subscribe`/`getSnapshot` (React-compatible), `getRowId` validation, patch queue + RAF-batched apply + cell-update coalescing above threshold. Framework-agnostic; no DOM.

**Packages touched.** `@bmesh/core`.

**Prerequisites.** Phase 1.

**Exit criteria.** `createGrid` is fully driveable from a test: set filter, observe query state transition `idle → loading → success`, observe row cache populated, simulate abort, observe error in state. Patch coalescing tested under simulated burst (10k cell-updates → < N applied DOM patches per frame). All without rendering anything.

**Deliverables.** A headless grid that can be programmatically driven and verified, with sub-millisecond cell-update latency for visible cells.

**Relevant ADRs/Context.** ADR-0002 (pull model), ADR-0003 (live updates, server-authoritative), ADR-0004 (renderer mode abstraction surface).

---

## Phase 3 — React shell, base rendering

**Status:** ☑ plan written, implementation complete · **Plan file:** [2026-05-15-phase-03-react-shell-base-rendering.md](./2026-05-15-phase-03-react-shell-base-rendering.md)

**Scope.** `@bmesh/react` ships the `<BMesh>` component + `FixedHeightDomRenderer`. DOM virtualization on both axes (rows + columns). Sticky header. Aggressive row pool (recycled DOM nodes, mutate cells instead of unmount/mount). Scroll container wires into the core's viewport math. `useSyncExternalStore` hooks bind cell DOM to the core's per-cell pub/sub channels. _Structural_ CSS only — no colors, no borders, no fonts. The grid functions but is visually plain.

**Packages touched.** `@bmesh/react`.

**Prerequisites.** Phase 2.

**Exit criteria.** Run a Vite dev page with `<BMesh adapter={inMemory(rows)} columns={...}/>`; scroll smoothly through 100k rows at 60fps; cells update via patches with no full re-renders; column virtualization keeps DOM node count bounded. Tested via Playwright for scroll behavior + virtualization correctness; unit tests with @testing-library/react for component shape.

**Deliverables.** First browser-visible grid. Demo lives in `apps/examples`.

**Relevant ADRs/Context.** ADR-0001 (React shell), ADR-0004 (renderer mode), ADR-0005 (structural CSS only).

---

## Phase 4A — Core interaction surface

**Status:** ⌛ plan written · **Plan file:** [2026-05-16-phase-04a-core-interaction-surface.md](./2026-05-16-phase-04a-core-interaction-surface.md)

**Scope.** Clean up the interaction state model before React builds on it. Use `columnId: string` for `CellRef`, `RangeSelection.anchor`, `RangeSelection.focus`, and `FocusedCell`; keep `GridState.version` at `1` because state persistence has not shipped. Add `rowAnchorId` to explicit selection so Shift-click row ranges do not depend on volatile React state. Use `gridApi.focusCell(rowId, columnId?)`, defaulting to the first visible column. Derive `NormalizedColumn.copyable` so shells can distinguish field-backed columns, view-only custom columns with `valueGetter`, and non-copyable actions columns. Add semantic `gridApi.events.selectionChange` and `gridApi.events.sortChange` channels for live-region output and header ARIA. Add a pure sort-cycle helper for asc → desc → clear and shift-multi-sort behavior. Add column visibility validation so `setColumnVisibility` cannot hide the last visible column.

**Packages touched.** `@bmesh/core`.

**Prerequisites.** Phase 3.

**Exit criteria.** Core tests prove focus/range state serializes with `columnId`, `focusCell` targets schema and view-only columns, `NormalizedColumn.copyable` is derived correctly, selection/sort events fire exactly once per accepted state change, sort-cycle helper output matches the Phase 5 UX, and hiding the final visible column returns a `validation` `GridError`.

**Deliverables.** Truthful core interaction primitives that address visible cells by column id rather than data field.

**Relevant ADRs/Context.** ADR-0008 (column ownership), ADR-0009 (display pipeline). CONTEXT.md: Focused Cell, Range Selection, Actions Column, View-only Column.

---

## Phase 4B — React shell, interactions

**Status:** ⌛ plan written · **Plan file:** [2026-05-16-phase-04b-react-shell-interactions.md](./2026-05-16-phase-04b-react-shell-interactions.md)

**Scope.** WAI-ARIA Data Grid pattern in markup — the root is `role="grid"` for a flat grid and `role="treegrid"` once the row model is expandable (grouping active or detail rows configured), so row `aria-expanded`/`aria-level` are valid ARIA; the keyboard map is identical for both (refined in the post-Phase-10 accessibility correction). Keyboard map: arrows / Home / End / Ctrl+Home / Ctrl+End / PageUp / PageDown / Tab / Shift+Tab / Space / Shift+Space / Ctrl+A / Ctrl+C / Shift+arrows / Esc. Focused cell management (one tab stop on the grid; arrows internal) wired through `gridApi.focusCell`. Selection model wiring: independent row multi-select and range selection; row click replaces row selection, Ctrl/Meta-click toggles rows, Shift-click extends from the row anchor, cell mousedown+drag creates a range, Shift+arrows extend the cell range, and Esc clears range before row selection. Copy-as-TSV on Ctrl/Cmd+C uses visible left-pin → main → right-pin order, skips hidden columns, emits blank fields for non-copyable columns, uses `getFormattedCellValue`, joins rows with CRLF, replaces tabs and line breaks with spaces, and blocks copy across unloaded virtual gaps with a live-region message. Add stable selectors: `data-bmesh-row-id="<rowId>"` and `data-bmesh-column-id="<columnId>"`. React owns debounced live-region message formatting from core semantic events and the existing messages map.

**Packages touched.** `@bmesh/react`.

**Prerequisites.** Phase 4A.

**Exit criteria.** Full keyboard nav verified in Playwright. Screen-reader output verified by accessibility test (`@axe-core/playwright`). Range copy TSV verified across number, currency, date, view-only custom, actions, pinned, hidden, and unloaded-gap scenarios.

**Deliverables.** Trader-grade keyboard grid.

**Relevant ADRs/Context.** Q17 (a11y scope). CONTEXT.md: Focused Cell, Range Selection.

---

## Phase 5 — Column UI + BaseUI defaults

**Status:** ⌛ plan written · **Plan file:** [2026-05-16-phase-05-column-ui-base-ui.md](./2026-05-16-phase-05-column-ui-base-ui.md)

**Scope.** Keep `@bmesh/react` as the shell and create `@bmesh/base-ui` for optional BaseUI-backed default controls. `@bmesh/react` exposes the composable header surface: header render props/slots, column action helpers, resize/reorder hooks, and state mutation wiring through `GridApi`. `@bmesh/base-ui` depends on `@bmesh/react` and BaseUI, and ships the default accessible column menu and header controls. Sort indicator chevrons in column headers (single & multi-sort with sequence numbers). Sort UX: click cycles asc → desc → unsorted; Shift-click adds/advances/removes multi-sort using the core helper. Column resize handles with min 40px, max 1000px; double-click autosizes from header + first 50 visible rows with a 200ms scan budget. Column reorder by drag is constrained to the column's current pin zone; cross-zone movement happens through the menu. Column visibility toggle blocks hiding the final visible column. Column menu opened via header button or Alt+Down: sort asc/desc/clear, pin start/end/unpin, hide, autosize. No filter UI yet (that's Phase 7).

**Packages touched.** `@bmesh/react`, `@bmesh/base-ui`.

**Prerequisites.** Phase 4A; Phase 4B for complete keyboard interaction tests.

**Exit criteria.** All column-state mutations round-trip through `GridApi` (single source of truth), survive grid remount via `applyState`, and are not held only in React refs. `@bmesh/react` has no BaseUI dependency. `@bmesh/base-ui` provides the default menu implementation and carries the BaseUI peer dependency. Drag-reorder + resize work with mouse and keyboard/a11y paths. Pinned columns are RTL-correct via CSS logical properties.

**Deliverables.** Full column manipulation UX, with the shell remaining design-system-neutral and optional defaults available from `@bmesh/base-ui`.

**Relevant ADRs/Context.** Q5/Q15 (pinned columns + state). CONTEXT.md: Pinned Column.

**Parallelism note.** After Phase 4A lands, Phase 4B and Phase 5 can proceed in parallel. Phase 5 only needs Phase 4B for complete end-to-end keyboard/browser coverage.

---

## Phase 6 — Themes

**Status:** ⌛ plan written · **Plan file:** [2026-05-18-phase-06-themes.md](./2026-05-18-phase-06-themes.md)

**Scope.** Audit `@bmesh/react` structural CSS to confirm zero visual opinions (no color/border/font in structural rules). Build `@bmesh/themes` as a CSS-first package with `tokens.css`, `light.css`, `dark.css`, compact and comfortable density files, and `print.css` exported as CSS subpaths. Theme and density files use zero-specificity `:where([data-bmesh-theme="..."])` and `:where([data-bmesh-density="..."])` selectors so multiple themes can coexist per grid. Add ADR-0010 for the stable token contract, including `--bmesh-tone-{danger,success,warning,info,neutral}-{bg,fg,border}` for downstream `@bmesh/finance`. Add React `data-bmesh-column-type` markers on header and data cells so themes can align and format numeric/currency columns. Print stylesheet is scoped to currently rendered rows only; full devirtualized print is deferred to Phase 15.

**Packages touched.** `@bmesh/themes`, `@bmesh/react` (semantic markers + audit), `apps/examples`.

**Prerequisites.** Phase 3 (so there are class names to style).

**Exit criteria.** CSS subpath exports resolve from `@bmesh/themes`. Visual regression suite (Playwright screenshot) covers unthemed fallback, light, dark, compact, comfortable, RTL, and print-media modes in `apps/examples`. Audit test rejects visual rules in `@bmesh/react` structural CSS and keeps `docs/STRUCTURAL-CSS-ALLOWLIST.md` in sync. ADR-0010 committed. Tone tokens locked.

**Deliverables.** Pretty-out-of-the-box grid.

**Relevant ADRs/Context.** ADR-0005 (structural vs themes split). ADR-0010 (design token contract, created by this phase). Q11/Q18 (CSS + i18n).

---

## Phase 7 — Filtering UI

**Status:** ⌛ plan written · **Plan file:** [2026-05-18-phase-07-filtering-ui.md](./2026-05-18-phase-07-filtering-ui.md)

**Scope.** Add typed, capability-aware per-column filtering with one predicate per column in v1. Core owns `ColumnFilterModel`, `columnFilters`, validation, state migration to `GridState.version: 2`, and processing into one adapter `FilterExpr`. Programmatic `GridState.filter` remains independent and is AND-merged with processed column filters; `setFilter()` never mutates `columnFilters`, and `clearAllColumnFilters()` never mutates the programmatic filter. `@bmesh/react` exposes neutral filter hooks, header filter slots, chip label formatting, and a sibling `<BMeshToolbar>`. `@bmesh/base-ui` provides default non-modal popover filter controls and active filter chips. Advanced filter builder and multi-predicate-per-column UI are deferred.

**Packages touched.** `@bmesh/core`, `@bmesh/react`, `@bmesh/base-ui`, `apps/examples`.

**Prerequisites.** Phase 5 (column menu surface).

**Exit criteria.** `GridState.version` is 2 with v1 migration coverage. Column filter models are discriminated unions and empty UI-equivalent models delete their map entries. Adapter queries receive exactly one effective `FilterExpr`. Missing restored column filters drop with warning; known view-only column filters fail validation. Each column type renders the correct default filter UI. Debounce is owned by BaseUI controls and clears on unmount. Filter popovers are non-modal and axe-clean. Capability gating verified: an adapter advertising only `eq` shows only `eq`.

**Deliverables.** Per-column filtering works against any adapter.

**Relevant ADRs/Context.** ADR-0002 (capability negotiation), ADR-0008 (schema vs view-only columns), ADR-0009 (display pipeline). CONTEXT.md: Filter Expression, Predicate, Operator, Grid State.

---

## Phase 8 — Grouping + pinned summary rows

**Status:** ☑ plan written, implementation complete · **Plan file:** [2026-05-19-phase-08-grouping-pinned-summary-rows.md](./2026-05-19-phase-08-grouping-pinned-summary-rows.md)

**Scope.** Server-side grouping in the `Query` round-trip: `groupBy: GroupClause[]` and `aggregations: AggregationClause[]`. Core introduces a discriminated `RenderRow` body model for data and group rows while pinned rows remain separate sticky panels. Group rows support a hybrid expansion contract: inline child groups/leaf rows are used when supplied by the adapter, otherwise expansion issues a scoped child query. Group row rendering includes expand chevron, level indentation, row count, and aggregate value display. Pinned summary rows wire through both app-static config and `GetRowsResponse.pinnedTop` / `pinnedBottom`, with capability-gated adapter rows.

**Packages touched.** `@bmesh/core`, `@bmesh/react`, `@bmesh/base-ui`, `apps/examples`.

**Prerequisites.** Phases 1, 3.

**Exit criteria.** Grouping by 1–3 levels works against `InMemoryAdapter`. Expand/collapse state persists in `GridState`. Pinned rows render correctly (top + bottom) and remain outside selection/copy/live-patch behavior. Aggregations (sum/avg/count/min/max) round-trip through query and render on group rows. `aria-level`/`aria-expanded` on group rows and pinned/body row indexing are verified. BaseUI column menu can group and ungroup field-backed columns.

**Deliverables.** Server-side rollup with pinned grand totals.

**Relevant ADRs/Context.** Q6/Q6b (grouping scope), Q3 (pinned rows). CONTEXT.md: Group Row, Pinned Summary Row, Synthetic Row.

---

## Phase 9 — Detail rows

**Status:** ✅ implementation complete · **Plan file:** [2026-05-19-phase-09-detail-rows.md](./2026-05-19-phase-09-detail-rows.md)

**Scope.** Bounded variable-height synthetic row variant: data/group rows stay fixed-height, expanded Detail Rows are variable-height (measured). React exposes `renderDetail` plus height bounds; core owns `toggleDetail`, `setDetailExpansion`, `setRenderRowHeight`, `expandedDetail`, and detail `RenderRow` projection. Renderer recomputes layout when detail expands/collapses or remeasures; scroll position is preserved via a scroll-anchor technique. `aria-expanded` lives on the parent data row; the detail row gets `role="row"` with a full-width `role="gridcell"`. Keyboard: Right arrow expands; Left collapses.

**Packages touched.** `@bmesh/core` (variable-height path), `@bmesh/react` (chevron + render).

**Prerequisites.** Phase 8 (synthetic row infra).

**Exit criteria.** Click expand → detail panel appears, layout reflows, scroll anchored. Collapse symmetric. State survives `applyState`. Render perf: expanding 100 detail rows simultaneously stays under 200ms.

**Deliverables.** In-row detail expansion for audit/match-reason content.

**Relevant ADRs/Context.** Q5 / Q (detail rows MVP decision). CONTEXT.md: Detail Row, Synthetic Row.

---

## Phase 10 — Conditional formatting

**Status:** ☑ plan written, implementation complete · **Plan file:** [2026-06-02-phase-10-conditional-formatting.md](./2026-06-02-phase-10-conditional-formatting.md)

**Scope.** Per-column `cellClassName`, `cellStyle`, `cellClassRules`; grid-level `rowClassName`, `rowStyle`, `rowClassRules`. Both callbacks (`(value, row, col) => string | undefined`) and declarative rules (`{ "is-break": (value, row) => boolean }`) supported and merged. Application order documented: callback string + rule-matched classes accumulate, deduped, merged with built-in `.bmesh-cell-*` classes. Pinned summary rows participate. Performance: memoize per-row class derivation when row identity is stable.

**Packages touched.** `@bmesh/core` (signatures, application logic), `@bmesh/react` (render application).

**Prerequisites.** Phase 3.

**Exit criteria.** Three example scenarios verified in tests: "red row when status=break"; "red cell when amount < 0"; "yellow row when amount > threshold via classRules"; cross-effects (multiple rules matching) verified.

**Deliverables.** All finance visual differentiation works via plain config.

**Relevant ADRs/Context.** Q4 (conditional formatting). CONTEXT.md: Tone.

---

## Phase 11 — Actions + context menu + bulk toolbar

**Status:** ⌛ plan written, implementation underway · **Plan file:** [2026-06-02-phase-11-actions-context-menu-bulk-toolbar.md](./2026-06-02-phase-11-actions-context-menu-bulk-toolbar.md)

**Scope.** Actions column type (`type: "actions"`): renders `actions[]` per row with display=auto (inline buttons up to N, kebab beyond). `requiresConfirm` opens a confirm dialog. Context menu events: `onCellContextMenu`, `onRowContextMenu`, `onHeaderContextMenu` with anchor rects. `@bmesh/base-ui` extends its Phase 5 defaults with BaseUI-backed context-menu and confirm-dialog components; `@bmesh/react` exposes only the neutral slots/events needed to mount them. `<GridToolbar>` component with declarative `bulkActions`, selection count display, clear button, `auto` button-vs-menu layout. All action handlers receive a `ctx` object (`gridApi`, `refresh`, `closeMenu`).

**Packages touched.** `@bmesh/react`, `@bmesh/base-ui`.

**Prerequisites.** Phase 4B (selection), Phase 5 (column system), Phase 6 (themes for button styling).

**Exit criteria.** Action column renders correctly. Right-click anywhere triggers correct context-menu event with right anchor. `@bmesh/base-ui` menu and confirm dialog work in light + dark themes. Toolbar reflects selection count and clears properly. `@bmesh/react` remains free of BaseUI dependencies.

**Deliverables.** Full row-action / context-menu / bulk-action UX.

**Relevant ADRs/Context.** Q5/Q7 (row affordances + bulk toolbar). CONTEXT.md: Actions Column, Action, Row Action, Bulk Action.

---

## Phase 12 — Select-all-across-pages

**Status:** ☑ implementation complete · **Plan file:** `docs/plans/2026-06-02-phase-12-select-all-across-pages.md`

**Scope.** Extend `Selection<TRow>` discriminated union with `{ kind: "all-matching"; scope: AllMatchingScope<TRow>; excludedRowIds: Set<string> }`, where `AllMatchingScope<TRow> = { filter? }` is a filter-only matched-set descriptor (not a range-bearing `Query`). Adapter capability gate (`selectAllAcrossPages: boolean`). UI: when `totalCount > loaded`, show a precision-driven banner (`Select all M` / `Select all ~M` / `Select all matching rows`) via `useSelectionBanner` + `BMeshSelectAllBanner`; click escalates to all-matching. Newly scrolled rows render as pre-selected via the core `isRowSelected` helper. Ctrl/Cmd-click on an all-matching selection toggles the row in `excludedRowIds`; plain/Shift click demotes to explicit; `Ctrl/Cmd+A` escalates loaded→all-matching gated by capability. An all-matching `scope.filter` must canonically equal the active filter at every ingress (`setSelection` rejects on mismatch; `initialState`/`applyState`/view-change auto-clear). Bulk-action handlers receive the selection and either iterate rowIds (explicit) or hand `scope.filter` to a server bulk endpoint (all-matching). Built on the owned `applyState` partial-patch contract (T0.1: `ClearableGridStatePatch` + `onUnknownRef`) and the selection lifecycle invariant (T0.3: row-delete prune by kind, view-change auto-clear, ingress filter-equality, extended `selectionChange.source`).

**Packages touched.** `@bmesh/core` (selection model + UI banner state), `@bmesh/react` (banner UI, render-as-selected behavior).

**Prerequisites.** Phase 11 (toolbar surface).

**Exit criteria.** Banner appears, promotes, demotes correctly. Newly fetched rows render as selected when in all-matching mode. Bulk action handler reads selection kind & dispatches correctly in a worked example.

**Deliverables.** Gmail-style select-all-across-pages.

**Relevant ADRs/Context.** Q7 (bulk action + select-all). CONTEXT.md: Selection (Explicit / All-Matching), Virtual Selection.

---

## Phase 13 — Live updates

**Status:** ☑ implementation complete · **Plan file:** [2026-06-02-phase-13-live-updates.md](./2026-06-02-phase-13-live-updates.md)

**Scope.** `adapter.subscribe?(observer)` wiring in core. Patch types: `cell-update | row-update | row-insert | row-delete | row-move` + `onInvalidate` channel. RAF-batched apply. Coalesce cell-updates above threshold per `(rowId, field)`; never coalesce structural patches. Off-screen patches apply to cache. Server-authoritative behavior: grid never silently reorders. `InMemoryAdapter` emits structural patches on internal sort/filter changes via a `setData` API. Backpressure: queue-size + max-lag thresholds with "overwhelmed" signal that allows adapter to `onInvalidate` + refetch.

**Packages touched.** `@bmesh/core`, `@bmesh/react` (cell DOM patch application).

**Prerequisites.** Phase 2, Phase 3.

**Exit criteria.** A simulated 10k cell-update burst lands at < N applied DOM mutations per frame (target: 60fps). Structural patches (insert/delete/move) preserve order. `setData(newRows)` on `InMemoryAdapter` emits coherent patch sequences and grid state ends up correct. RTL-style ticker demo in `apps/examples`.

**Deliverables.** Finance ticker scenario works end-to-end.

**Relevant ADRs/Context.** ADR-0003 (live updates), Q16 (patch behaviors). CONTEXT.md: Patch, Backpressure Coalescing.

---

## Phase 14 — State persistence + URL sync

**Status:** ☑ plan written, implementation complete · **Plan file:** [2026-06-02-phase-14-state-persistence-url-sync.md](./2026-06-02-phase-14-state-persistence-url-sync.md)

**Scope.** Versioned `GridState` JSON shape covering columns (order/widths/visibility/pinning), sort, filter, groupBy, expandedGroups, expandedDetail, selection. `gridApi.getState()` / `gridApi.applyState(state, { partial?: boolean })`. `serializeState(state) → string` (base64+JSON default), `deserializeState(s) → state` with version migrations. `useUrlState(api, opts)` React hook: read URL hash on mount → apply, subscribe to state changes → debounced write back, listen to `popstate` → re-apply. **Carryover from Phase 7:** match `applyState({partial:true})` field-clearing semantics — `filter`/`columnFilters` currently honor key-presence (so `undefined` clears), while `sort`/`groupBy` use a defined-check (so `undefined` keeps the current value). URL round-trip needs a single rule for all fields.

**Packages touched.** `@bmesh/core` (state + serializer), `@bmesh/react` (hook).

**Prerequisites.** Phases 4, 5, 7, 8 (most state finalized).

**Exit criteria.** Round-trip: serialize → URL → deserialize → applyState reproduces a complex view (filter + sort + group + pinned + expanded). Version migration tested (mock a v0 state, migrate to v1, verify equivalence). `popstate` handling tested.

**Deliverables.** Shareable URLs, browser-back navigation correctness.

**Relevant ADRs/Context.** Q15 (persistence). CONTEXT.md: Grid State.

---

## Phase 15 — Export + print

**Status:** ☑ complete · **Plan file:** `docs/plans/2026-06-02-phase-15-export-print.md`

**Scope.** Viewport-independent `ExportRequest<TRow>` (T0.8) and an `exportRows?(request, ctx?)` adapter seam (InMemory stops slicing — `all-filtered` exports every matching row). A single shared native-value extractor (numbers/Dates stay typed), an RFC-4180 CSV builder (delimiter-aware quoting, UTF-8 BOM option, configurable delimiter) and a downstream `^[=+\-@]` formula-injection sanitizer applied only to string/formatted output. Abortable `api.exportData({ format, scope, values, includePinned, signal, onProgress, csv, buildContent })` with `all-filtered` / `selection` / `loaded` scopes, plus `getLoadedRows` / `getLoadedRowIds`. React `downloadBlob` and an idempotent `printGrid` (devirtualize → print → restore on `afterprint`, with a restore guard). `@bmesh/export-excel` (ExcelJS peer) ships `buildExcelWorkbook` + pure `styleCell` + tone→fill map (native typed cells). `@bmesh/base-ui` adds the Export menu / Print button. Guide: `docs/guides/export-print.md`. Deferred (§9): client PDF (routes via `adapter.exportRows(...,'pdf')`), round-trip import, and group header/summary export rows (v1 exports leaf rows in group order).

**Packages touched.** `@bmesh/core` (CSV), `@bmesh/export-excel` (new), `@bmesh/themes` (print CSS already there from Phase 6, just verified).

**Prerequisites.** Phases 6, 10.

**Exit criteria.** CSV export round-trips for all four scopes; round-trip respects column order/visibility/formatters. Excel export produces a valid `.xlsx` openable in Excel/LibreOffice with colored cells matching applied class rules. Print preview snapshots verified.

**Deliverables.** Compliance-grade export.

**Relevant ADRs/Context.** Q6 (export + print).

---

## Phase 16 — REST adapter

**Status:** ☐ not started · **Plan file:** _(to be drafted)_

**Scope.** `@bmesh/adapter-rest`: a configurable adapter that translates `Query` into URL query parameters + JSON body. Pluggable URL/encoding strategy (offset/limit query params, sort as `?sort=field:asc,field2:desc`, filter as serialized expression or a user-supplied encoder). `AbortSignal` threaded into `fetch`. `getRows` / optional `exportRows` (returns URL or Blob). `subscribe` omitted (REST is poll-only). Capabilities declared per configuration: `randomAccess: true`, `totalCount: "exact" | "approximate" | "none"` based on response shape.

**Packages touched.** `@bmesh/adapter-rest` (new).

**Prerequisites.** Phases 1, 2 (contract solid).

**Exit criteria.** Passes the shared adapter-contract test suite. Worked example in `apps/examples` against a mock REST server (e.g., JSON Server or Hono mock).

**Deliverables.** First real-world adapter that proves the contract scales.

**Relevant ADRs/Context.** ADR-0002. CONTEXT.md: Adapter, Capability.

---

## Phase 17 — DevExtreme adapter

**Status:** ☐ not started · **Plan file:** _(to be drafted)_

**Scope.** `@bmesh/adapter-devextreme`: translates `Query` → DevExtreme `LoadOptions` (`skip`, `take`, `sort`, `filter`, `group`, `totalSummary`, `groupSummary`). Translates response shape back to `GetRowsResponse`. Supports DevExtreme `customStore`/`CustomStore` and `ODataStore`/`OData v4` flavors via strategy. Filter operators mapped: `eq` → `=`, `gt` → `>`, etc. Grouping responses unwrapped into our `Group Row` shape.

**Packages touched.** `@bmesh/adapter-devextreme` (new).

**Prerequisites.** Phases 1, 8.

**Exit criteria.** Adapter-contract test suite passes. Demo against a DevExtreme-compatible mock backend.

**Deliverables.** Drop-in option for shops migrating from DevExtreme DataGrid.

**Relevant ADRs/Context.** ADR-0002.

---

## Phase 18 — Finance helpers

**Status:** ☐ not started · **Plan file:** _(to be drafted)_

**Scope.** `@bmesh/finance` package shipping: `StatusCell` (config: `{ values: Record<string, { label, tone }> }`), `ConfidenceCell` (config: `{ showBar?, threshold? }`, renders 0–1 as percentage + optional bar), `DeltaCell` (config: `{ unit, showArrow, precision }`, renders signed delta with directional color + arrow). All three are renderers compatible with `type: "custom"` + `subtype` tag. Theme additions to `@bmesh/themes`: tone tokens already laid down in Phase 6 are exercised; `.bmesh-row-{break,matched,pending,escalated}` convention classes provided in default themes; documented opt-in pattern: `rowClassName: row => \`bmesh-row-${row.status}\``.

**Packages touched.** `@bmesh/finance` (new), `@bmesh/themes` (small additions).

**Prerequisites.** Phases 6, 10.

**Exit criteria.** Each renderer has unit tests + visual regression. Worked finance example in `apps/examples`.

**Deliverables.** First "finance-flavored" presentational pack.

**Relevant ADRs/Context.** ADR-0007 (v1 finance-readiness). CONTEXT.md: Tone, Finance Cell Renderer.

---

## Phase 19 — Multi-grid

**Status:** ☐ not started · **Plan file:** _(to be drafted)_

**Scope.** `@bmesh/multi-grid` package: `Match`, `MatchSet`, and `createMultiGrid({ grids, matchSet, layout, scrollSync, selectionSync, highlightPaired })` → coordinator. `MatchSet` API (`getMatchesForLeft`/`getMatchesForRight`). `<MultiGrid>` React component with `side-by-side` and `stacked` layouts. By-pair scroll (default) and `locked` mode. Selection sync as `.bmesh-paired-highlight` class (not actual selection). Wires into `gridApi.events` (`onRowClick`, `onRowFocus`) and imperative methods (`scrollToRow`, `focusCell`, `highlight`). Filter/sort/columns independent per grid. Coordinator teardown on unmount.

**Packages touched.** `@bmesh/multi-grid` (new). Also confirms `@bmesh/core` exposes the events + imperative methods (added in Phase 2, but verify).

**Prerequisites.** Phases 2 (events), 3 (rendering), 4 (selection).

**Exit criteria.** Worked finance example in `apps/examples` (bank stmt left, ledger right) with synthetic 1:N matches. Click a left row → right scrolls to all partners → all partners get highlight. Layout toggle works. Coordinator unmount leaves no listeners.

**Deliverables.** Dual-grid finance UX.

**Relevant ADRs/Context.** ADR-0006 (multi-grid coordination). CONTEXT.md: MultiGrid Coordinator, Match, MatchSet, Partner Row Highlight.

---

## Phase 20 — i18n bridge

**Status:** ☐ not started · **Plan file:** _(to be drafted)_

**Scope.** `@bmesh/i18n-i18next` thin bridge: accepts a configured i18next instance + a namespace; produces a `messages` object whose values are derived from `t()` calls. `bmesh` already supports a `messages` map; this bridge keeps translations in sync when language changes via a `messages` factory that re-reads on `i18n.on("languageChanged")`. ~100 LOC.

**Packages touched.** `@bmesh/i18n-i18next` (new).

**Prerequisites.** Phases 3+ (messages used in the React shell).

**Exit criteria.** Language switch test: changing `i18n.language` re-renders grid with translated strings without re-creating `GridApi`. Worked example using English + Portuguese.

**Deliverables.** First-class i18next integration for shops with existing i18n.

**Relevant ADRs/Context.** Q18 (i18n strategy).

---

## Phase 21 — Docs site + examples

**Status:** ✅ impl complete · **Plan file:** [2026-06-02-phase-21-docs-site-examples.md](./2026-06-02-phase-21-docs-site-examples.md)

**Scope.** `apps/docs`: Astro documentation site backed by Markdown/MDX files that remain readable directly in the repository. Sections: Getting started, Adapter contract, Column system, Filters, Sorting, Grouping, Selection, Live updates, State persistence, Themes, Finance UI, Multi-grid, i18n, FAQ. Per-feature interactive examples embedded. `apps/examples`: runnable per-adapter examples (InMemory, REST mock, DevExtreme mock, finance dual-grid, ticker live updates). The examples double as integration test fixtures consumed by Playwright tests across earlier phases — wiring already in place; this phase polishes them and adds the docs site.

**Packages touched.** `apps/docs`, `apps/examples`.

**Prerequisites.** All earlier phases (this is the showcase).

**Exit criteria.** Docs site builds + deploys to GitHub Pages. Every documented API has at least one runnable example. Read-time of getting-started page < 5 min.

**Deliverables.** Public-facing docs.

**Relevant ADRs/Context.** None directly; this is presentation.

---

## Phase 22 — Release prep

**Status:** ⌛ plan written, implementation underway · **Plan file:** [2026-06-02-phase-22-release-prep.md](./2026-06-02-phase-22-release-prep.md)

**Scope.** Ship bmesh's first public `0.1.0` as a fixed-lockstep group of ~11 `@bmesh/*` packages via **tokenless npm Trusted Publishing** (GitHub Actions OIDC; `id-token: write` + `contents: write`, **no `NPM_TOKEN`, no `--provenance`**). Per-package publish metadata + `private: true` on non-shipped packages; tier-framed per-package READMEs (required-neutral core vs optional batteries) + a regrouped root README; `CONTRIBUTING.md`, `SECURITY.md`, `.github/CODEOWNERS`; and a release gate = the dist Playwright suite + `publint` + `@arethetypeswrong/cli` + a fresh-tarball `npm install` import smoke + a neutral peer-dependency-boundary check. A **Release-foundation** mini-phase (scope lock + Changesets fixed group + trusted-publish bootstrap runbook) lands before Phase 21.

**Packages touched.** All packages (metadata + READMEs) + root.

**Prerequisites.** All earlier phases.

**Exit criteria.** The release gate passes locally and in CI. Merging the Changesets "Version Packages" PR bumps all ~11 packages in lockstep to `0.1.0` and publishes them to npm over OIDC (no token). Hello-world install + import flow verified by the fresh-tarball smoke.

**Deliverables.** First public release. The thing actually ships.

**Relevant ADRs/Context.** Q19 (tooling), Q20 (distribution / license).

---

## Cross-phase concerns (handled inside phases, surfaced here for visibility)

- **TDD discipline.** Every phase plan must start with the failing test, then implementation, then commit. The skill enforces this.
- **Type coherence.** Types named in Phase 1 (e.g. `Adapter`, `Query`, `Selection`) must be referenced verbatim in later phases — no renames between plans without an explicit migration step.
- **CI green at every commit.** Plans must respect this: no plan ends mid-feature with red tests.
- **Performance budgets.** Phases 3, 9, 13 carry numeric perf targets (60fps scroll, < 200ms expand-100-details, <N applied DOM patches/frame under 10k-burst). The plan files must include the measurement command and the threshold.
- **Accessibility budgets.** Phases 4, 8, 9, 11 require `@axe-core/playwright` to pass with zero violations on the worked example.

## Deferred to v1.5+ (not in scope for this roadmap)

Recorded in ADR-0007 as the canonical list. Quick reminder of the bigger ones: editing (inline cells, range paste, undo/redo), fill handle, pivot tables, aggregates-over-selection, tree-data rows, drag-and-drop matching, N>2 grid coordination, PDF export, variable-height-default rendering, canvas rendering, multi-user collaboration / presence, cell-level audit history UI, comments/notes/attachments, 4-eyes approval flow, GraphQL adapter, OData adapter, full custom column-type registry.

Each one has a documented architectural seam already in v1; consult ADR-0007's table to find which seam.

---

## v2: finance workspace master plan (council)

- [2026-12-21-bmesh-finance-workspace-master-plan.md](./2026-12-21-bmesh-finance-workspace-master-plan.md) — status **DRAFT r3**. Three-model council plan (Opus 5.5, Fable 5.2, Gemini Neon) for the finance workspace (Standard/Split/Stack) and prototype parity (Items page, Close summary): invariants, requirements (`R-REC/R-PRO/R-AUR/R-NFR`), decisions `D-1..D-36`, contracts, edge cases, perf contract, phases `P0..P12`, ADRs 0015–0028. Supersedes this roadmap for v2 work once approved.

---

## Next step

Start implementing [Phase 0](./2026-05-15-phase-00-bootstrap.md), then update this index when implementation is complete. After Phase 0 is merged, implement [Phase 1](./2026-05-15-phase-01-core-types-in-memory-adapter.md). The checkbox table is the running status.
