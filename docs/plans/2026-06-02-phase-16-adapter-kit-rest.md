# Phase 16 — Adapter Kit + REST Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. TDD throughout: write the failing test, run it and confirm it fails, write the minimal implementation, run it and confirm it passes, then commit.

**Goal:** Ship `@hbfs-grid/adapter-kit` (an optional authoring kit with `createCallbackAdapter` + base plumbing helpers and a re-exported capability-gated contract suite) and `@hbfs-grid/adapter-rest` (a generic REST adapter built on the kit), proving the third-party adapter path against the bare `Adapter` contract.

**Architecture:** The kit owns the repetitive plumbing every adapter author re-writes — capability defaulting, `AbortSignal` composition, HTTP-error→`GridError` mapping, group-tree→`GroupRow` reconstruction, aggregation re-keying, and offset/cursor pagination math — exposed as pure helpers plus a `createCallbackAdapter` factory. The capability-gated contract suite (refactored out of `@hbfs-grid/core`'s hard-coded assertions) and a reusable Hono fixture server over `contractRows` are re-exported only from `@hbfs-grid/adapter-kit/testing` so Vitest + Hono stay test-only. `@hbfs-grid/adapter-rest` is built entirely on the kit: it translates a `Query` into a `RequestPlan`, calls `fetch`, normalizes the response, and feeds the kit helpers — proving the kit is honest.

**Tech Stack:** TypeScript strict mode (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`), Bun workspaces, Vitest, Hono (test-only fixture server), `AbortSignal.any`/`AbortSignal.timeout` (Node 24 / modern DOM), tsdown build, oxlint + oxfmt, Conventional Commits, Changesets.

---

## Required Reading

- `docs/plans/2026-06-02-phases-10-22-design.md` — §3 T0.5 + T0.8, §5 Phase 16, §4 roster, §6 sequencing, §8 glossary, §9 deferred.
- `docs/adr/0013-adapter-family-and-authoring-kit.md` — the governing ADR (roster, capability-gated suite, `ExportRequest`, row/group counts).
- `docs/adr/0002-pull-model-adapter-with-capability-negotiation.md` — the bare adapter contract this kit wraps.
- `packages/core/src/adapter/adapter.ts` — `Adapter<TRow>`, `GetRowsResponse<TRow>`, `GetRowsResponseBase<TRow>`, `GetRowsResult<TRow>`.
- `packages/core/src/adapter/capabilities.ts` — `AdapterCapabilities`, `defaultInMemoryCapabilities`, `ExportFormat`.
- `packages/core/src/adapter/query.ts` — `Query<TRow>`, `Range`, `FilterExpr<TRow>`, `SortClause`, `GroupClause`, `AggregationClause`.
- `packages/core/src/adapter/errors.ts` — `GridError`, `gridError`, `ok`, `err`, `AdapterResult`.
- `packages/core/src/grouping/group-rows.ts` — `GroupRow<TRow>`, `GroupChildren<TRow>`, `GroupScopePart<TRow>`.
- `packages/core/src/grouping/aggregate.ts` — `AggregationResult`, `AggregationValue`.
- `packages/core/src/testing/adapter-contract.ts` — the suite to refactor (T0.5).
- `packages/core/src/in-memory-adapter/in-memory-adapter.ts` + `cursor.ts` — reference adapter the suite already exercises.

## Prerequisites

- **Phase 15 has landed T0.8** — `ExportRequest<TRow>` is exported from `@hbfs-grid/core`, and `Adapter.exportRows` has the seam `exportRows?(request: ExportRequest<TRow>, ctx?: { signal? })`. This phase **consumes** that type; it does not define it. (Task 9 references it; if Phase 15 has not landed it yet, that task records the gap and the kit ships `exportRows` passthrough typed against `@hbfs-grid/core`'s `ExportRequest<TRow>`.)
- Phases 1 and 2 complete: `Adapter` contract, `Query`, `GetRowsResponse`, `InMemoryAdapter`, and the existing contract test exist.
- T0.9 (`GetRowsResponse.groupCount`) is **owned by Phase 17/8, not this phase.** The kit's group helpers pass `groupCount` through when an adapter supplies it but this phase does not implement the runtime row/group count split.

## Scope Commitments

- **OWNED (Task 0, opening tasks):**
  - T0.5: refactor `packages/core/src/testing/adapter-contract.ts` into capability-gated blocks (drop the unconditional `filtering.enabled` assertion) + ship a reusable Hono fixture server over `contractRows`.
  - `@hbfs-grid/adapter-kit`: `createCallbackAdapter` + base helpers (capability defaulting, `AbortSignal.any`/`.timeout`, `mapHttpError → GridError`, group-tree→`GroupRow`, aggregation re-keying, offset/cursor pagination); suite re-exported from `@hbfs-grid/adapter-kit/testing` only.
- **THEN:** `@hbfs-grid/adapter-rest` built on the kit — `RequestPlan` strategy, default `encodeFilter` (verbatim JSON tree in POST body), `mapResponse` normalizer, `fetch` override + headers resolver, offset default + configurable cursor mode.
- **CONSUMED (not re-implemented):** T0.8 `ExportRequest<TRow>` from Phase 15.
- Both new packages depend on `@hbfs-grid/core` **types only**; neither imports `@hbfs-grid/react`. The kit's main entry imports **no** Vitest/Hono.
- DoD additions: docs section, runnable `apps/examples` example (REST against the Hono fixture), Changeset. No new core message keys are introduced by this phase (adapters are headless plumbing); the message-catalog DoD is satisfied as a no-op and noted in the final review.

## Public API Shape

New `@hbfs-grid/adapter-kit` exports (`packages/adapter-kit/src/index.ts`):

```ts
// Capability defaulting
export interface CallbackCapabilitiesInput { /* deep-partial of AdapterCapabilities */ }
export const resolveCapabilities: (input?: CallbackCapabilitiesInput) => AdapterCapabilities;

// AbortSignal composition
export const composeSignals: (
  signals: readonly (AbortSignal | undefined)[],
  timeoutMs?: number,
) => AbortSignal | undefined;

// HTTP error mapping
export const mapHttpError: (response: { status: number; statusText?: string }, body?: unknown) => GridError;

// Group-tree reconstruction
export interface GroupNode { key: unknown; field: string; rowCount: number; aggregations?: AggregationResult; children?: readonly GroupNode[]; rows?: readonly unknown[]; }
export const buildGroupRows: <TRow>(nodes: readonly GroupNode[], aggregationKeys: readonly string[]) => readonly GroupRow<TRow>[];

// Aggregation re-keying
export const rekeyAggregations: (
  raw: Record<string, unknown>,
  clauses: readonly AggregationClause<unknown>[],
) => AdapterResult<AggregationResult>;

// Pagination math
export const resolveOffsetWindow: (range: OffsetRange) => { skip: number; take: number };
export const resolveCursorWindow: (range: CursorRange, decode: (c: string) => AdapterResult<number>) => AdapterResult<{ skip: number; take: number; basis: number }>;
export const encodeOffsetCursor: (offset: number) => string;
export const decodeOffsetCursor: (cursor: string) => AdapterResult<number>;

// Factory
export interface CallbackAdapterConfig<TRow> {
  columns: readonly ColumnDef<TRow>[];
  capabilities?: CallbackCapabilitiesInput;
  getRows: (query: Query<TRow>, ctx: { signal?: AbortSignal }) => Promise<GetRowsResult<TRow>>;
  exportRows?: (request: ExportRequest<TRow>, ctx: { signal?: AbortSignal }) => Promise<AdapterResult<Blob | string | Uint8Array>>;
  subscribe?: (observer: PatchObserver<TRow>) => () => void;
}
export const createCallbackAdapter: <TRow>(config: CallbackAdapterConfig<TRow>) => Adapter<TRow>;
```

New `@hbfs-grid/adapter-kit/testing` exports (`packages/adapter-kit/src/testing/index.ts`):

```ts
export { adapterContract, contractRows, contractColumns } from "@hbfs-grid/core/testing";
export type { AdapterContractOptions, ContractRow } from "@hbfs-grid/core/testing";
export { createContractServer } from "./contract-server"; // Hono fixture server
export type { ContractServer } from "./contract-server";
```

New `@hbfs-grid/adapter-rest` exports (`packages/adapter-rest/src/index.ts`):

```ts
export interface RequestPlan { method: "GET" | "POST"; url: string; headers?: Record<string, string>; body?: string; }
export interface RestResponseEnvelope<TRow> { rows: readonly TRow[]; totalCount?: number; groupCount?: number; groups?: readonly GroupNode[]; nextCursor?: string; prevCursor?: string; }
export interface RestAdapterConfig<TRow> {
  url: string;
  columns: readonly ColumnDef<TRow>[];
  capabilities?: CallbackCapabilitiesInput;
  mode?: "offset" | "cursor";
  urlLengthCap?: number;
  fetch?: typeof globalThis.fetch;
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  encodeFilter?: (filter: FilterExpr<TRow>) => unknown;
  planRequest?: (query: Query<TRow>, ctx: { url: string; encodeFilter: (f: FilterExpr<TRow>) => unknown; urlLengthCap: number }) => RequestPlan;
  mapResponse?: (raw: unknown, query: Query<TRow>) => AdapterResult<RestResponseEnvelope<TRow>>;
  timeoutMs?: number;
}
export const createRestAdapter: <TRow>(config: RestAdapterConfig<TRow>) => Adapter<TRow>;
export const flattenFilterParams: <TRow>(filter: FilterExpr<TRow>) => Record<string, string>;
```

## File Structure

Core (T0.5 refactor):

- Modify: `packages/core/src/testing/adapter-contract.ts` — gate every block by declared capability; drop the unconditional `filtering.enabled` assertion.
- Modify: `packages/core/src/testing/adapter-contract.test.ts` — exercise gated blocks via InMemory capability variants.

Adapter Kit (new package):

- Create: `packages/adapter-kit/package.json`
- Create: `packages/adapter-kit/tsconfig.json`
- Create: `packages/adapter-kit/README.md`
- Create: `packages/adapter-kit/src/index.ts` — public re-exports.
- Create: `packages/adapter-kit/src/capabilities.ts` + `.test.ts` — `resolveCapabilities`.
- Create: `packages/adapter-kit/src/abort.ts` + `.test.ts` — `composeSignals`.
- Create: `packages/adapter-kit/src/http-error.ts` + `.test.ts` — `mapHttpError`.
- Create: `packages/adapter-kit/src/group-tree.ts` + `.test.ts` — `buildGroupRows`, `GroupNode`.
- Create: `packages/adapter-kit/src/aggregations.ts` + `.test.ts` — `rekeyAggregations`.
- Create: `packages/adapter-kit/src/pagination.ts` + `.test.ts` — offset/cursor window math + cursor codec.
- Create: `packages/adapter-kit/src/create-callback-adapter.ts` + `.test.ts` — the factory.
- Create: `packages/adapter-kit/src/testing/index.ts` — re-export the suite + fixture server.
- Create: `packages/adapter-kit/src/testing/contract-server.ts` — Hono fixture server over `contractRows`.
- Create: `packages/adapter-kit/src/testing/contract-server.test.ts` — fixture-server self-test.

Adapter REST (build out the existing stub):

- Modify: `packages/adapter-rest/package.json` — add `@hbfs-grid/core`/`@hbfs-grid/adapter-kit` deps + `./testing` not needed.
- Modify: `packages/adapter-rest/tsconfig.json` — unchanged structurally (already composite).
- Modify: `packages/adapter-rest/README.md`
- Modify: `packages/adapter-rest/src/index.ts` — public re-exports.
- Create: `packages/adapter-rest/src/request-plan.ts` + `.test.ts` — `planRequest`, default `encodeFilter`, `flattenFilterParams`.
- Create: `packages/adapter-rest/src/map-response.ts` + `.test.ts` — default `mapResponse` normalizer.
- Create: `packages/adapter-rest/src/create-rest-adapter.ts` + `.test.ts` — the factory (uses the kit).
- Create: `packages/adapter-rest/src/contract.test.ts` — runs the kit's `adapterContract` against the REST adapter over the Hono fixture.

Workspace + DoD:

- Modify: `tsconfig.json` — add `./packages/adapter-kit` reference.
- Modify: `package.json` (root) — add `hono` dev dependency.
- Modify: `apps/examples/package.json` — add `@hbfs-grid/adapter-kit` + `@hbfs-grid/adapter-rest` workspace deps; add `hono` dev dep.
- Create: `apps/examples/src/rest.tsx` — REST adapter against an in-process Hono fixture.
- Modify: `apps/examples/src/main.tsx` — register the `rest` route (if a router exists) or export it.
- Create: `apps/examples/tests/hbfs-grid-adapter-rest.spec.ts` — Playwright coverage.
- Create: `apps/docs/src/content/adapter-kit-and-rest.md` — docs section.
- Modify: `docs/plans/INDEX.md` — set Phase 16 plan written.
- Create: `.changeset/phase-sixteen-adapter-kit-rest.md`

---

## Implementation Tasks

### Task 1: Capability-gate the adapter-contract suite (T0.5, part 1)

**Files:**

- Modify: `packages/core/src/testing/adapter-contract.ts`
- Modify: `packages/core/src/testing/index.ts`
- Test: `packages/core/src/testing/adapter-contract.test.ts`

- [ ] **Step 0: Export the contract fixtures as values from `@hbfs-grid/core/testing`.**

The fixture server (Task 11) and the kit's testing re-export (Task 12) import `contractRows`/`contractColumns` by package path. Today `packages/core/src/testing/index.ts` exports only `adapterContract` + the `ContractRow`/`AdapterContractOptions` types. Add the value exports:

```ts
export { adapterContract, contractColumns, contractRows } from "./adapter-contract";
export type { AdapterContractOptions, ContractRow } from "./adapter-contract";
```

(Replace the existing first line of `index.ts`; keep the `manual-scheduler` exports below it unchanged.)

- [ ] **Step 1: Write failing tests for capability gating.**

Add to `packages/core/src/testing/adapter-contract.test.ts` (below the existing `adapterContract(...)` call):

```ts
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";

adapterContract(
  "InMemoryAdapter contract (filtering disabled)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { filtering: { enabled: false, operators: [] } },
    }),
);

adapterContract(
  "InMemoryAdapter contract (no grouping)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { grouping: { enabled: false } },
    }),
);
```

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/core/src/testing/adapter-contract.test.ts`

Expected: FAIL — the suite hard-asserts `adapter.capabilities.filtering.enabled === true` (line 35) and runs the grouping block unconditionally, so the filtering-disabled and no-grouping variants throw.

- [ ] **Step 3: Gate the `declares capabilities` block.**

In `packages/core/src/testing/adapter-contract.ts`, replace the body of the `it("declares capabilities", ...)` test:

```ts
    it("declares capabilities", () => {
      const adapter = createAdapter();
      expect(typeof adapter.capabilities.filtering.enabled).toBe("boolean");
      expect(["exact", "approximate", "none"]).toContain(adapter.capabilities.totalCount);
    });
```

- [ ] **Step 4: Gate the filter/sort/paginate block behind declared capability.**

Replace `it("filters, sorts, and paginates rows", ...)` so it adapts to the declared capabilities. Build the query conditionally and assert against the declared behavior:

```ts
    it("filters, sorts, and paginates rows", async () => {
      const adapter = createAdapter();
      const caps = adapter.capabilities;
      const query: Query<ContractRow> = {
        range: { kind: "offset", offset: 0, limit: caps.filtering.enabled ? 1 : 10 },
      };
      if (caps.filtering.enabled) {
        query.filter = {
          kind: "predicate",
          predicate: { field: "status", op: Operator.Eq, value: "break" },
        };
      }
      if (caps.sorting.enabled) {
        query.sort = [{ field: "amount", direction: "asc" }];
      }

      const result = await adapter.getRows(query);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.kind).toBe("flat");
      if (result.value.kind !== "flat") throw new Error("expected flat rows");

      if (caps.filtering.enabled) {
        expect(result.value.rows).toEqual([{ id: "3", status: "break", amount: 20 }]);
        if (caps.totalCount === "exact") expect(result.value.totalCount).toBe(2);
      } else {
        expect(result.value.rows.length).toBe(contractRows.length);
        if (caps.totalCount === "exact") expect(result.value.totalCount).toBe(contractRows.length);
      }
    });
```

Add `import type { Query } from "../adapter/query";` at the top.

- [ ] **Step 5: Gate the multi-sort path inside the validation block.**

Replace `it("returns validation failures for unsupported query fields", ...)` so it only asserts validation when sorting is enabled (an adapter with sorting disabled returns a different shape):

```ts
    it("returns validation failures for unsupported sort fields", async () => {
      const adapter = createAdapter();
      if (!adapter.capabilities.sorting.enabled) return;
      const result = await adapter.getRows({
        range: { kind: "offset", offset: 0, limit: 1 },
        sort: [{ field: "missing" as keyof ContractRow & string, direction: "asc" }],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("validation");
    });
```

- [ ] **Step 6: Gate the grouping/aggregation block.**

Wrap the `it("groups and aggregates rows", ...)` test in a capability check by reading capabilities through a fresh adapter at registration time. Replace the test body so it short-circuits when grouping is not declared:

```ts
    it("groups and aggregates rows", async () => {
      const adapter = createAdapter();
      if (!adapter.capabilities.grouping.enabled || !adapter.capabilities.aggregations.enabled) {
        return;
      }
      const result = await adapter.getRows({
        range: { kind: "offset", offset: 0, limit: 10 },
        groupBy: [{ field: "status" }],
        aggregations: [{ function: "sum", field: "amount", as: "sum" }],
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.kind).toBe("grouped");
      if (result.value.kind !== "grouped") throw new Error("expected grouped rows");
      expect(result.value.groups[0]).toMatchObject({
        kind: "group",
        key: "break",
        rowCount: 2,
        aggregations: { sum: 50 },
      });
    });
```

- [ ] **Step 7: Run and confirm PASS.**

Run: `bun run test -- packages/core/src/testing/adapter-contract.test.ts`

Expected: PASS — all three `adapterContract` registrations green.

- [ ] **Step 8: Typecheck + commit.**

Run: `bun run typecheck`

Commit: `test(core): capability-gate the adapter-contract suite`

---

### Task 2: Scaffold the `@hbfs-grid/adapter-kit` package

**Files:**

- Create: `packages/adapter-kit/package.json`
- Create: `packages/adapter-kit/tsconfig.json`
- Create: `packages/adapter-kit/README.md`
- Create: `packages/adapter-kit/src/index.ts`
- Modify: `tsconfig.json` (root)

- [ ] **Step 1: Create `packages/adapter-kit/package.json`.**

```json
{
  "name": "@hbfs-grid/adapter-kit",
  "version": "0.0.0",
  "files": [
    "dist",
    "README.md"
  ],
  "type": "module",
  "sideEffects": false,
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    },
    "./testing": {
      "types": "./dist/testing/index.d.ts",
      "import": "./dist/testing/index.js"
    }
  },
  "scripts": {
    "build": "cd ../.. && HBFS_GRID_TSDOWN_PACKAGE=adapter-kit bun run build:packages"
  },
  "dependencies": {
    "@hbfs-grid/core": "workspace:*"
  },
  "peerDependencies": {
    "hono": "^4.0.0"
  },
  "peerDependenciesMeta": {
    "hono": {
      "optional": true
    }
  }
}
```

- [ ] **Step 2: Create `packages/adapter-kit/tsconfig.json`.**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "composite": true,
    "rootDir": "src",
    "outDir": "dist"
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Create `packages/adapter-kit/README.md`.**

```md
# @hbfs-grid/adapter-kit

Optional authoring kit for writing `@hbfs-grid` adapters against the bare `Adapter`
contract in `@hbfs-grid/core`. Ships `createCallbackAdapter` plus pure plumbing
helpers (capability defaulting, `AbortSignal` composition, HTTP-error mapping,
group-tree reconstruction, aggregation re-keying, pagination math). The
capability-gated contract suite and a reusable Hono fixture server are
re-exported from `@hbfs-grid/adapter-kit/testing` only, so Vitest and Hono stay
out of the runtime entry.

Tier: optional adapter. Depends on `@hbfs-grid/core` types only; never `@hbfs-grid/react`.
```

- [ ] **Step 4: Create a placeholder `packages/adapter-kit/src/index.ts`.**

```ts
export {};
```

- [ ] **Step 5: Register the package in the root `tsconfig.json`.**

In `tsconfig.json`, add to the `references` array (keep alphabetical with the existing `adapter-devextreme`/`adapter-rest` entries):

```json
    {
      "path": "./packages/adapter-kit"
    },
```

- [ ] **Step 6: Install so the workspace symlink resolves.**

Run: `bun install`

Expected: lockfile updates; `@hbfs-grid/adapter-kit` symlinked into `node_modules`.

- [ ] **Step 7: Typecheck + commit.**

Run: `bun run typecheck`

Commit: `chore(adapter-kit): scaffold package skeleton`

---

### Task 3: Capability defaulting helper

**Files:**

- Create: `packages/adapter-kit/src/capabilities.ts`
- Test: `packages/adapter-kit/src/capabilities.test.ts`

- [ ] **Step 1: Write failing tests.**

Create `packages/adapter-kit/src/capabilities.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { resolveCapabilities } from "./capabilities";

describe("resolveCapabilities", () => {
  it("defaults to a conservative read-only adapter", () => {
    const caps = resolveCapabilities();
    expect(caps.pagination).toBe("offset");
    expect(caps.filtering.enabled).toBe(false);
    expect(caps.sorting.enabled).toBe(false);
    expect(caps.grouping.enabled).toBe(false);
    expect(caps.aggregations.enabled).toBe(false);
    expect(caps.totalCount).toBe("none");
    expect(caps.liveUpdates).toBe(false);
    expect(caps.selectAllAcrossPages).toBe(false);
    expect(caps.exportFormats).toEqual([]);
  });

  it("deep-merges nested capability groups without dropping declared fields", () => {
    const caps = resolveCapabilities({
      pagination: "cursor",
      filtering: { enabled: true, operators: [] },
      sorting: { enabled: true },
      totalCount: "exact",
    });
    expect(caps.pagination).toBe("cursor");
    expect(caps.filtering.enabled).toBe(true);
    expect(caps.sorting.enabled).toBe(true);
    expect(caps.sorting.multi).toBe(false);
    expect(caps.totalCount).toBe("exact");
  });
});
```

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-kit/src/capabilities.test.ts`

Expected: FAIL — `./capabilities` does not exist.

- [ ] **Step 3: Implement `resolveCapabilities`.**

Create `packages/adapter-kit/src/capabilities.ts`:

```ts
import type {
  AdapterCapabilities,
  AggregationCapabilities,
  ExportFormat,
  FilteringCapabilities,
  GroupingCapabilities,
  MutationCapabilities,
  PaginationMode,
  SortingCapabilities,
  TotalCountPrecision,
} from "@hbfs-grid/core";

export interface CallbackCapabilitiesInput {
  pagination?: PaginationMode;
  filtering?: Partial<FilteringCapabilities>;
  sorting?: Partial<SortingCapabilities>;
  grouping?: Partial<GroupingCapabilities>;
  aggregations?: Partial<AggregationCapabilities>;
  totalCount?: TotalCountPrecision;
  dottedPaths?: boolean;
  liveUpdates?: boolean;
  mutations?: Partial<MutationCapabilities>;
  pinnedRows?: boolean;
  exportFormats?: readonly ExportFormat[];
  selectAllAcrossPages?: boolean;
}

const conservativeDefaults = (): AdapterCapabilities => ({
  pagination: "offset",
  filtering: { enabled: false, operators: [] },
  sorting: { enabled: false, multi: false },
  grouping: { enabled: false },
  aggregations: { enabled: false, functions: [] },
  totalCount: "none",
  dottedPaths: false,
  liveUpdates: false,
  mutations: { writeCells: false, insertRows: false, deleteRows: false },
  pinnedRows: false,
  exportFormats: [],
  selectAllAcrossPages: false,
});

export const resolveCapabilities = (
  input: CallbackCapabilitiesInput = {},
): AdapterCapabilities => {
  const defaults = conservativeDefaults();
  return {
    ...defaults,
    ...input,
    filtering: { ...defaults.filtering, ...input.filtering },
    sorting: { ...defaults.sorting, ...input.sorting },
    grouping: { ...defaults.grouping, ...input.grouping },
    aggregations: { ...defaults.aggregations, ...input.aggregations },
    mutations: { ...defaults.mutations, ...input.mutations },
    exportFormats: input.exportFormats ? [...input.exportFormats] : defaults.exportFormats,
  };
};
```

Note: spreading `...input` after `...defaults` then re-overriding the nested objects keeps `exactOptionalPropertyTypes` happy because every nested group is rebuilt from a fully-defined default.

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-kit/src/capabilities.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit.**

Commit: `feat(adapter-kit): add resolveCapabilities defaulting helper`

---

### Task 4: AbortSignal composition helper

**Files:**

- Create: `packages/adapter-kit/src/abort.ts`
- Test: `packages/adapter-kit/src/abort.test.ts`

- [ ] **Step 1: Write failing tests.**

Create `packages/adapter-kit/src/abort.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { composeSignals } from "./abort";

describe("composeSignals", () => {
  it("returns undefined when given no signals and no timeout", () => {
    expect(composeSignals([])).toBeUndefined();
  });

  it("returns the lone signal when only one is provided and no timeout", () => {
    const controller = new AbortController();
    expect(composeSignals([controller.signal])).toBe(controller.signal);
  });

  it("aborts when any composed signal aborts", () => {
    const a = new AbortController();
    const b = new AbortController();
    const composed = composeSignals([a.signal, b.signal]);
    expect(composed?.aborted).toBe(false);
    b.abort();
    expect(composed?.aborted).toBe(true);
  });

  it("includes a timeout signal when timeoutMs is provided", () => {
    const composed = composeSignals([], 5);
    expect(composed).toBeInstanceOf(AbortSignal);
    expect(composed?.aborted).toBe(false);
  });

  it("ignores undefined signals", () => {
    const a = new AbortController();
    const composed = composeSignals([undefined, a.signal, undefined]);
    expect(composed).toBe(a.signal);
  });
});
```

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-kit/src/abort.test.ts`

Expected: FAIL — `./abort` does not exist.

- [ ] **Step 3: Implement `composeSignals`.**

Create `packages/adapter-kit/src/abort.ts`:

```ts
/**
 * Compose any number of caller signals with an optional per-request timeout into
 * a single AbortSignal via AbortSignal.any / AbortSignal.timeout. Returns the lone
 * signal verbatim when no composition is needed, and undefined when there is
 * nothing to abort on.
 */
export const composeSignals = (
  signals: readonly (AbortSignal | undefined)[],
  timeoutMs?: number,
): AbortSignal | undefined => {
  const present: AbortSignal[] = signals.filter((s): s is AbortSignal => s !== undefined);
  if (typeof timeoutMs === "number" && timeoutMs > 0) {
    present.push(AbortSignal.timeout(timeoutMs));
  }
  if (present.length === 0) {
    return undefined;
  }
  if (present.length === 1) {
    return present[0];
  }
  return AbortSignal.any(present);
};
```

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-kit/src/abort.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit.**

Commit: `feat(adapter-kit): add composeSignals AbortSignal helper`

---

### Task 5: HTTP error → GridError mapping

**Files:**

- Create: `packages/adapter-kit/src/http-error.ts`
- Test: `packages/adapter-kit/src/http-error.test.ts`

- [ ] **Step 1: Write failing tests.**

Create `packages/adapter-kit/src/http-error.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { mapHttpError } from "./http-error";

describe("mapHttpError", () => {
  it("maps 4xx (except 408/429) to a validation error", () => {
    const error = mapHttpError({ status: 400, statusText: "Bad Request" });
    expect(error.kind).toBe("validation");
    expect(error.message).toContain("400");
  });

  it("maps 5xx to a network error", () => {
    expect(mapHttpError({ status: 500 }).kind).toBe("network");
    expect(mapHttpError({ status: 503 }).kind).toBe("network");
  });

  it("maps 408 and 429 to network (transient)", () => {
    expect(mapHttpError({ status: 408 }).kind).toBe("network");
    expect(mapHttpError({ status: 429 }).kind).toBe("network");
  });

  it("maps unrecognized status to unknown", () => {
    expect(mapHttpError({ status: 0 }).kind).toBe("unknown");
  });

  it("carries the body as the cause", () => {
    const body = { detail: "nope" };
    expect(mapHttpError({ status: 422 }, body).cause).toBe(body);
  });
});
```

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-kit/src/http-error.test.ts`

Expected: FAIL — `./http-error` does not exist.

- [ ] **Step 3: Implement `mapHttpError`.**

Create `packages/adapter-kit/src/http-error.ts`:

```ts
import { gridError, type GridError } from "@hbfs-grid/core";

export interface HttpErrorResponse {
  status: number;
  statusText?: string;
}

/**
 * Map an HTTP failure response to a typed GridError. 4xx (except the transient
 * 408/429) is a validation error; 5xx and 408/429 are network; anything else
 * (e.g. status 0 from a thrown fetch) is unknown.
 */
export const mapHttpError = (response: HttpErrorResponse, body?: unknown): GridError => {
  const { status } = response;
  const label = response.statusText ? `${status} ${response.statusText}` : `${status}`;
  const message = `Adapter request failed with HTTP ${label}.`;

  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) {
    return gridError("network", message, body);
  }
  if (status >= 400 && status <= 499) {
    return gridError("validation", message, body);
  }
  return gridError("unknown", message, body);
};
```

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-kit/src/http-error.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit.**

Commit: `feat(adapter-kit): add mapHttpError GridError mapper`

---

### Task 6: Aggregation re-keying

**Files:**

- Create: `packages/adapter-kit/src/aggregations.ts`
- Test: `packages/adapter-kit/src/aggregations.test.ts`

- [ ] **Step 1: Write failing tests.**

Create `packages/adapter-kit/src/aggregations.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { rekeyAggregations } from "./aggregations";

describe("rekeyAggregations", () => {
  it("maps raw server keys onto the clause `as` names", () => {
    const result = rekeyAggregations(
      { sum_amount: 50, cnt: 3 },
      [
        { function: "sum", field: "amount", as: "sum_amount" },
        { function: "count", as: "cnt" },
      ],
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ sum_amount: 50, cnt: 3 });
  });

  it("coerces Date-typed values through and keeps null for missing keys", () => {
    const result = rekeyAggregations({}, [{ function: "max", field: "when", as: "latest" }]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ latest: null });
  });

  it("returns an adapter error when a value is not an AggregationValue", () => {
    const result = rekeyAggregations(
      { bad: { nested: true } },
      [{ function: "sum", field: "amount", as: "bad" }],
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("adapter");
  });
});
```

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-kit/src/aggregations.test.ts`

Expected: FAIL — `./aggregations` does not exist.

- [ ] **Step 3: Implement `rekeyAggregations`.**

Create `packages/adapter-kit/src/aggregations.ts`:

```ts
import {
  err,
  gridError,
  ok,
  type AdapterResult,
  type AggregationClause,
  type AggregationResult,
  type AggregationValue,
} from "@hbfs-grid/core";

const isAggregationValue = (value: unknown): value is AggregationValue =>
  value === null ||
  typeof value === "number" ||
  typeof value === "string" ||
  typeof value === "boolean" ||
  value instanceof Date;

/**
 * Re-key a raw server aggregation record onto each clause's `as` name, validating
 * that every value is a legal AggregationValue. A missing key resolves to null
 * (the same convention as the in-memory aggregator). A value of the wrong shape
 * is an adapter contract violation.
 */
export const rekeyAggregations = (
  raw: Record<string, unknown>,
  clauses: readonly AggregationClause<unknown>[],
): AdapterResult<AggregationResult> => {
  const result: AggregationResult = {};
  for (const clause of clauses) {
    const value = Object.prototype.hasOwnProperty.call(raw, clause.as) ? raw[clause.as] : null;
    if (!isAggregationValue(value)) {
      return err(
        gridError("adapter", `Aggregation "${clause.as}" returned a non-scalar value.`, value),
      );
    }
    result[clause.as] = value;
  }
  return ok(result);
};
```

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-kit/src/aggregations.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit.**

Commit: `feat(adapter-kit): add rekeyAggregations helper`

---

### Task 7: Group-tree → GroupRow reconstruction

**Files:**

- Create: `packages/adapter-kit/src/group-tree.ts`
- Test: `packages/adapter-kit/src/group-tree.test.ts`

- [ ] **Step 1: Write failing tests.**

Create `packages/adapter-kit/src/group-tree.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { buildGroupRows, type GroupNode } from "./group-tree";

interface Row {
  id: string;
  status: string;
  amount: number;
}

describe("buildGroupRows", () => {
  it("reconstructs a flat group level into GroupRow[]", () => {
    const nodes: GroupNode[] = [
      { field: "status", key: "break", rowCount: 2, aggregations: { sum: 50 } },
      { field: "status", key: "matched", rowCount: 1, aggregations: { sum: 10 } },
    ];
    const rows = buildGroupRows<Row>(nodes, ["sum"]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      kind: "group",
      level: 0,
      field: "status",
      key: "break",
      rowCount: 2,
      aggregations: { sum: 50 },
      id: "group:status:\"break\"",
    });
    expect(rows[0]?.path).toEqual([{ field: "status", key: "break" }]);
  });

  it("recurses nested groups and assigns levels + composite ids", () => {
    const nodes: GroupNode[] = [
      {
        field: "status",
        key: "break",
        rowCount: 2,
        children: [{ field: "amount", key: 20, rowCount: 1 }],
      },
    ];
    const rows = buildGroupRows<Row>(nodes, []);
    const child = rows[0]?.children;
    expect(child?.kind).toBe("groups");
    if (child?.kind !== "groups") throw new Error("expected nested groups");
    expect(child.groups[0]?.level).toBe(1);
    expect(child.groups[0]?.id).toBe("group:status:\"break\"|amount:20");
  });

  it("attaches leaf rows when a node carries rows", () => {
    const nodes: GroupNode[] = [
      { field: "status", key: "matched", rowCount: 1, rows: [{ id: "2", status: "matched", amount: 10 }] },
    ];
    const rows = buildGroupRows<Row>(nodes, []);
    expect(rows[0]?.children).toEqual({ kind: "rows", rows: [{ id: "2", status: "matched", amount: 10 }] });
  });

  it("defaults missing aggregation keys to null", () => {
    const nodes: GroupNode[] = [{ field: "status", key: "break", rowCount: 2 }];
    const rows = buildGroupRows<Row>(nodes, ["sum"]);
    expect(rows[0]?.aggregations).toEqual({ sum: null });
  });
});
```

The `id` encoding mirrors `@hbfs-grid/core`'s `group-rows.ts` (`group:` prefix, `field:JSON.stringify(key)` parts joined by `|`, with date/bigint/number forms left as `${typeof}:${JSON.stringify(key)}` for primitives). The kit's encoder reproduces the primitive branch only; adapters that emit exotic keys (symbol) must pre-stringify (documented in §9-style deferral note).

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-kit/src/group-tree.test.ts`

Expected: FAIL — `./group-tree` does not exist.

- [ ] **Step 3: Implement `buildGroupRows`.**

Create `packages/adapter-kit/src/group-tree.ts`:

```ts
import type { AggregationResult, AggregationValue, GroupChildren, GroupRow, GroupScopePart } from "@hbfs-grid/core";

export interface GroupNode {
  field: string;
  key: unknown;
  rowCount: number;
  aggregations?: Record<string, AggregationValue>;
  children?: readonly GroupNode[];
  rows?: readonly unknown[];
}

const encodeKey = (key: unknown): string => {
  if (key === undefined) return "undefined";
  if (typeof key === "number" && Number.isNaN(key)) return "number:NaN";
  if (typeof key === "bigint") return `bigint:${key.toString()}`;
  if (key instanceof Date) return `date:${key.toISOString()}`;
  return `${typeof key}:${JSON.stringify(key)}`;
};

const encodePart = (field: string, key: unknown): string => `${field}:${encodeKey(key)}`;

const resolveAggregations = (
  raw: Record<string, AggregationValue> | undefined,
  aggregationKeys: readonly string[],
): AggregationResult => {
  const result: AggregationResult = {};
  for (const key of aggregationKeys) {
    result[key] = raw && Object.prototype.hasOwnProperty.call(raw, key) ? (raw[key] as AggregationValue) : null;
  }
  return result;
};

const buildLevel = <TRow>(
  nodes: readonly GroupNode[],
  aggregationKeys: readonly string[],
  level: number,
  parentParts: readonly string[],
  parentPath: readonly GroupScopePart<TRow>[],
): readonly GroupRow<TRow>[] =>
  nodes.map((node) => {
    const parts = [...parentParts, encodePart(node.field, node.key)];
    const path: readonly GroupScopePart<TRow>[] = [
      ...parentPath,
      { field: node.field as GroupScopePart<TRow>["field"], key: node.key },
    ];

    let children: GroupChildren<TRow> | undefined;
    if (node.children && node.children.length > 0) {
      children = { kind: "groups", groups: buildLevel<TRow>(node.children, aggregationKeys, level + 1, parts, path) };
    } else if (node.rows) {
      children = { kind: "rows", rows: node.rows as readonly TRow[] };
    }

    const groupRow: GroupRow<TRow> = {
      kind: "group",
      id: `group:${parts.join("|")}`,
      level,
      field: node.field as GroupRow<TRow>["field"],
      key: node.key,
      path,
      rowCount: node.rowCount,
      aggregations: resolveAggregations(node.aggregations, aggregationKeys),
    };
    if (children) {
      groupRow.children = children;
    }
    return groupRow;
  });

/**
 * Reconstruct an adapter's server group tree into the core GroupRow projection,
 * assigning levels, composite ids (matching @hbfs-grid/core's encoder for primitive
 * keys), paths, and aggregation records keyed by the requested aggregation `as` names.
 */
export const buildGroupRows = <TRow>(
  nodes: readonly GroupNode[],
  aggregationKeys: readonly string[],
): readonly GroupRow<TRow>[] => buildLevel<TRow>(nodes, aggregationKeys, 0, [], []);
```

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-kit/src/group-tree.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit.**

Commit: `feat(adapter-kit): add buildGroupRows tree reconstruction`

---

### Task 8: Pagination window math + cursor codec

**Files:**

- Create: `packages/adapter-kit/src/pagination.ts`
- Test: `packages/adapter-kit/src/pagination.test.ts`

- [ ] **Step 1: Write failing tests.**

Create `packages/adapter-kit/src/pagination.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  decodeOffsetCursor,
  encodeOffsetCursor,
  resolveCursorWindow,
  resolveOffsetWindow,
} from "./pagination";

describe("resolveOffsetWindow", () => {
  it("maps an offset range to skip/take", () => {
    expect(resolveOffsetWindow({ kind: "offset", offset: 20, limit: 10 })).toEqual({
      skip: 20,
      take: 10,
    });
  });
});

describe("offset cursor codec", () => {
  it("round-trips an offset", () => {
    const cursor = encodeOffsetCursor(40);
    const decoded = decodeOffsetCursor(cursor);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.value).toBe(40);
  });

  it("rejects a malformed cursor", () => {
    const decoded = decodeOffsetCursor("!!!not-base64!!!");
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) expect(decoded.error.kind).toBe("adapter");
  });
});

describe("resolveCursorWindow", () => {
  const decode = decodeOffsetCursor;

  it("starts at the decoded offset for a next page", () => {
    const cursor = encodeOffsetCursor(10);
    const result = resolveCursorWindow({ kind: "cursor", cursor, direction: "next", limit: 5 }, decode);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ skip: 10, take: 5, basis: 10 });
  });

  it("walks back by limit for a prev page, clamped at zero", () => {
    const cursor = encodeOffsetCursor(3);
    const result = resolveCursorWindow({ kind: "cursor", cursor, direction: "prev", limit: 5 }, decode);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ skip: 0, take: 5, basis: 3 });
  });

  it("defaults a missing cursor to offset 0", () => {
    const result = resolveCursorWindow({ kind: "cursor", direction: "next", limit: 5 }, decode);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ skip: 0, take: 5, basis: 0 });
  });
});
```

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-kit/src/pagination.test.ts`

Expected: FAIL — `./pagination` does not exist.

- [ ] **Step 3: Implement pagination helpers.**

Create `packages/adapter-kit/src/pagination.ts`:

```ts
import { err, gridError, ok, type AdapterResult, type CursorRange, type OffsetRange } from "@hbfs-grid/core";

interface CursorPayload {
  offset: number;
}

export const encodeOffsetCursor = (offset: number): string =>
  btoa(JSON.stringify({ offset } satisfies CursorPayload));

export const decodeOffsetCursor = (cursor: string): AdapterResult<number> => {
  try {
    const parsed = JSON.parse(atob(cursor)) as Partial<CursorPayload>;
    const { offset } = parsed;
    if (!Number.isInteger(offset) || offset === undefined || offset < 0) {
      return err(gridError("adapter", "Malformed cursor."));
    }
    return ok(offset);
  } catch (cause) {
    return err(gridError("adapter", "Malformed cursor.", cause));
  }
};

export const resolveOffsetWindow = (range: OffsetRange): { skip: number; take: number } => ({
  skip: range.offset,
  take: range.limit,
});

export const resolveCursorWindow = (
  range: CursorRange,
  decode: (cursor: string) => AdapterResult<number>,
): AdapterResult<{ skip: number; take: number; basis: number }> => {
  const basisResult = range.cursor ? decode(range.cursor) : ok(0);
  if (!basisResult.ok) {
    return basisResult;
  }
  const basis = basisResult.value;
  const skip = range.direction === "next" ? basis : Math.max(0, basis - range.limit);
  return ok({ skip, take: range.limit, basis });
};
```

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-kit/src/pagination.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit.**

Commit: `feat(adapter-kit): add offset/cursor pagination helpers`

---

### Task 9: `createCallbackAdapter` factory

**Files:**

- Create: `packages/adapter-kit/src/create-callback-adapter.ts`
- Test: `packages/adapter-kit/src/create-callback-adapter.test.ts`

- [ ] **Step 1: Write failing tests.**

Create `packages/adapter-kit/src/create-callback-adapter.test.ts`:

```ts
import { ok, type ColumnDef, type GetRowsResult } from "@hbfs-grid/core";
import { describe, expect, it, vi } from "vitest";
import { createCallbackAdapter } from "./create-callback-adapter";

interface Row {
  id: string;
  amount: number;
}

const columns: ColumnDef<Row>[] = [{ id: "amount", field: "amount", type: "number" }];

describe("createCallbackAdapter", () => {
  it("wires getRows through and exposes resolved capabilities", async () => {
    const adapter = createCallbackAdapter<Row>({
      columns,
      capabilities: { filtering: { enabled: true, operators: [] }, totalCount: "exact" },
      getRows: async () =>
        ok({ kind: "flat", rows: [{ id: "1", amount: 10 }], totalCount: 1 }) satisfies GetRowsResult<Row>,
    });

    expect(adapter.capabilities.filtering.enabled).toBe(true);
    expect(adapter.capabilities.totalCount).toBe("exact");
    expect(adapter.columns).toBe(columns);

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "flat") {
      expect(result.value.rows).toEqual([{ id: "1", amount: 10 }]);
    }
  });

  it("short-circuits getRows with an aborted error when the signal is already aborted", async () => {
    const getRows = vi.fn();
    const adapter = createCallbackAdapter<Row>({ columns, getRows });
    const controller = new AbortController();
    controller.abort();

    const result = await adapter.getRows(
      { range: { kind: "offset", offset: 0, limit: 10 } },
      { signal: controller.signal },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("aborted");
    expect(getRows).not.toHaveBeenCalled();
  });

  it("omits subscribe and exportRows when not provided", () => {
    const adapter = createCallbackAdapter<Row>({
      columns,
      getRows: async () => ok({ kind: "flat", rows: [] }) satisfies GetRowsResult<Row>,
    });
    expect(adapter.subscribe).toBeUndefined();
    expect(adapter.exportRows).toBeUndefined();
  });

  it("forwards subscribe when provided", () => {
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    const adapter = createCallbackAdapter<Row>({
      columns,
      getRows: async () => ok({ kind: "flat", rows: [] }) satisfies GetRowsResult<Row>,
      subscribe,
    });
    const off = adapter.subscribe?.({});
    expect(subscribe).toHaveBeenCalledTimes(1);
    off?.();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
```

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-kit/src/create-callback-adapter.test.ts`

Expected: FAIL — `./create-callback-adapter` does not exist.

- [ ] **Step 3: Implement `createCallbackAdapter`.**

Create `packages/adapter-kit/src/create-callback-adapter.ts`:

```ts
import {
  err,
  gridError,
  type Adapter,
  type AdapterResult,
  type ColumnDef,
  type ExportRequest,
  type GetRowsResult,
  type PatchObserver,
  type Query,
} from "@hbfs-grid/core";
import { resolveCapabilities, type CallbackCapabilitiesInput } from "./capabilities";

export interface CallbackAdapterConfig<TRow> {
  columns: readonly ColumnDef<TRow>[];
  capabilities?: CallbackCapabilitiesInput;
  getRows: (query: Query<TRow>, ctx: { signal?: AbortSignal }) => Promise<GetRowsResult<TRow>>;
  exportRows?: (
    request: ExportRequest<TRow>,
    ctx: { signal?: AbortSignal },
  ) => Promise<AdapterResult<Blob | string | Uint8Array>>;
  subscribe?: (observer: PatchObserver<TRow>) => () => void;
}

/**
 * Build an Adapter from one callback per operation. Capabilities default
 * conservatively (read-only, offset, no count) and are deep-merged from the
 * supplied input. Aborted signals short-circuit before the callback runs.
 */
export const createCallbackAdapter = <TRow>(
  config: CallbackAdapterConfig<TRow>,
): Adapter<TRow> => {
  const capabilities = resolveCapabilities(config.capabilities);

  const adapter: Adapter<TRow> = {
    capabilities,
    columns: config.columns,
    getRows: async (query, ctx = {}) => {
      if (ctx.signal?.aborted) {
        return err(gridError("aborted", "The query was aborted."));
      }
      return config.getRows(query, ctx);
    },
  };

  if (config.subscribe) {
    adapter.subscribe = config.subscribe;
  }
  if (config.exportRows) {
    const exportRows = config.exportRows;
    adapter.exportRows = async (request, ctx = {}) => {
      if (ctx.signal?.aborted) {
        return err(gridError("aborted", "The export was aborted."));
      }
      return exportRows(request, ctx);
    };
  }

  return adapter;
};
```

Note: `adapter.getRows`/`adapter.subscribe`/`adapter.exportRows` are assigned on a mutable `Adapter<TRow>` object; `subscribe`/`exportRows` are added conditionally so `exactOptionalPropertyTypes` never sees an explicit `undefined`. The `exportRows` signature is the **T0.8** seam consumed from `@hbfs-grid/core` (Phase 15).

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-kit/src/create-callback-adapter.test.ts`

Expected: PASS. *(If `@hbfs-grid/core` does not yet export `ExportRequest` because Phase 15 has not landed, this step blocks on Phase 15 — record it in the return gaps and do not stub the type.)*

- [ ] **Step 5: Commit.**

Commit: `feat(adapter-kit): add createCallbackAdapter factory`

---

### Task 10: Kit main entry exports

**Files:**

- Modify: `packages/adapter-kit/src/index.ts`

- [ ] **Step 1: Write the main entry.**

Replace `packages/adapter-kit/src/index.ts`:

```ts
export { composeSignals } from "./abort";
export { rekeyAggregations } from "./aggregations";
export { resolveCapabilities } from "./capabilities";
export type { CallbackCapabilitiesInput } from "./capabilities";
export { createCallbackAdapter } from "./create-callback-adapter";
export type { CallbackAdapterConfig } from "./create-callback-adapter";
export { buildGroupRows } from "./group-tree";
export type { GroupNode } from "./group-tree";
export { mapHttpError } from "./http-error";
export type { HttpErrorResponse } from "./http-error";
export {
  decodeOffsetCursor,
  encodeOffsetCursor,
  resolveCursorWindow,
  resolveOffsetWindow,
} from "./pagination";
```

- [ ] **Step 2: Confirm the main entry imports no Vitest/Hono.**

Run: `bun run lint` and visually confirm `src/index.ts` references only `./abort`, `./aggregations`, `./capabilities`, `./create-callback-adapter`, `./group-tree`, `./http-error`, `./pagination` — none of which import `vitest` or `hono`.

- [ ] **Step 3: Typecheck the whole workspace.**

Run: `bun run typecheck`

Expected: PASS.

- [ ] **Step 4: Commit.**

Commit: `feat(adapter-kit): export kit public surface`

---

### Task 11: Hono contract fixture server (T0.5, part 2)

**Files:**

- Create: `packages/adapter-kit/src/testing/contract-server.ts`
- Test: `packages/adapter-kit/src/testing/contract-server.test.ts`
- Modify: `package.json` (root) — add `hono` dev dependency.

- [ ] **Step 1: Add Hono as a root dev dependency.**

Run: `bun add -D hono@^4.0.0`

Expected: `hono` appears under `devDependencies` in the root `package.json` and in `bun.lock`.

- [ ] **Step 2: Write a failing fixture-server self-test.**

Create `packages/adapter-kit/src/testing/contract-server.test.ts`:

```ts
import { Operator } from "@hbfs-grid/core";
import { contractRows } from "@hbfs-grid/core/testing";
import { describe, expect, it } from "vitest";
import { createContractServer } from "./contract-server";

describe("createContractServer", () => {
  it("returns all rows with a count for an empty query", async () => {
    const server = createContractServer();
    const response = await server.fetch(
      new Request("http://fixture/rows", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ range: { kind: "offset", offset: 0, limit: 10 } }),
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { rows: typeof contractRows; totalCount: number };
    expect(json.rows.length).toBe(3);
    expect(json.totalCount).toBe(3);
  });

  it("filters, sorts, and slices the offset window", async () => {
    const server = createContractServer();
    const response = await server.fetch(
      new Request("http://fixture/rows", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          range: { kind: "offset", offset: 0, limit: 1 },
          filter: { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
          sort: [{ field: "amount", direction: "asc" }],
        }),
      }),
    );
    const json = (await response.json()) as { rows: { id: string }[]; totalCount: number };
    expect(json.rows).toEqual([{ id: "3", status: "break", amount: 20 }]);
    expect(json.totalCount).toBe(2);
  });

  it("returns groups + groupCount for a grouped query", async () => {
    const server = createContractServer();
    const response = await server.fetch(
      new Request("http://fixture/rows", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          range: { kind: "offset", offset: 0, limit: 10 },
          groupBy: [{ field: "status" }],
          aggregations: [{ function: "sum", field: "amount", as: "sum" }],
        }),
      }),
    );
    const json = (await response.json()) as {
      groups: { field: string; key: unknown; rowCount: number; aggregations: Record<string, unknown> }[];
      totalCount: number;
      groupCount: number;
    };
    expect(json.groupCount).toBe(2);
    expect(json.groups[0]).toMatchObject({ field: "status", key: "break", rowCount: 2, aggregations: { sum: 50 } });
  });
});
```

- [ ] **Step 3: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-kit/src/testing/contract-server.test.ts`

Expected: FAIL — `./contract-server` does not exist.

- [ ] **Step 4: Implement the Hono fixture server over an InMemoryAdapter.**

Create `packages/adapter-kit/src/testing/contract-server.ts`:

```ts
import { InMemoryAdapter, type GroupRow, type Query } from "@hbfs-grid/core";
import { contractColumns, contractRows, type ContractRow } from "@hbfs-grid/core/testing";
import { Hono } from "hono";

export interface ContractServer {
  fetch: (request: Request) => Response | Promise<Response>;
}

interface RowsBody {
  query?: Query<ContractRow>;
}

const toGroupNode = (group: GroupRow<ContractRow>): unknown => ({
  field: group.field,
  key: group.key,
  rowCount: group.rowCount,
  aggregations: group.aggregations,
  children:
    group.children?.kind === "groups"
      ? group.children.groups.map(toGroupNode)
      : undefined,
  rows: group.children?.kind === "rows" ? group.children.rows : undefined,
});

/**
 * A reusable Hono fixture server over contractRows, backing both the adapter
 * contract test and the apps/examples REST demo. POST /rows accepts a Query in
 * the body and returns a normalized envelope { rows | groups, totalCount, groupCount }.
 */
export const createContractServer = (
  rows: readonly ContractRow[] = contractRows,
): ContractServer => {
  const adapter = new InMemoryAdapter<ContractRow>({
    rows,
    columns: contractColumns,
    getRowId: (row) => row.id,
  });

  const app = new Hono();
  app.post("/rows", async (c) => {
    const query = (await c.req.json()) as Query<ContractRow>;
    const result = await adapter.getRows(query);
    if (!result.ok) {
      return c.json({ error: result.error }, 400);
    }
    if (result.value.kind === "grouped") {
      return c.json({
        groups: result.value.groups.map(toGroupNode),
        totalCount: result.value.totalCount ?? 0,
        groupCount: result.value.groups.length,
      });
    }
    return c.json({
      rows: result.value.rows,
      totalCount: result.value.totalCount ?? 0,
      ...(result.value.nextCursor ? { nextCursor: result.value.nextCursor } : {}),
      ...(result.value.prevCursor ? { prevCursor: result.value.prevCursor } : {}),
    });
  });

  return { fetch: app.fetch };
};
```

The query is read directly from the JSON body (the demo and contract test always POST the full `Query`); the `RowsBody` interface above is unused and can be dropped — remove it before committing.

- [ ] **Step 5: Drop the unused `RowsBody` interface.**

Delete the `interface RowsBody { query?: Query<ContractRow>; }` block from `contract-server.ts`.

- [ ] **Step 6: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-kit/src/testing/contract-server.test.ts`

Expected: PASS.

- [ ] **Step 7: Commit.**

Commit: `feat(adapter-kit): add Hono contract fixture server`

---

### Task 12: Re-export the suite + fixture from `@hbfs-grid/adapter-kit/testing`

**Files:**

- Create: `packages/adapter-kit/src/testing/index.ts`

- [ ] **Step 1: Write the testing entry.**

Create `packages/adapter-kit/src/testing/index.ts`:

```ts
export { adapterContract, contractColumns, contractRows } from "@hbfs-grid/core/testing";
export type { AdapterContractOptions, ContractRow } from "@hbfs-grid/core/testing";
export { createContractServer } from "./contract-server";
export type { ContractServer } from "./contract-server";
```

- [ ] **Step 2: Verify the alias resolves in tests by adding a smoke import.**

Add to the top of `packages/adapter-kit/src/testing/contract-server.test.ts`:

```ts
import { adapterContract } from "../testing";
```

Then add at the bottom of the same file (outside `describe`):

```ts
adapterContract(
  "adapter-kit re-export smoke",
  () =>
    new InMemoryAdapter<ContractRow>({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
    }),
);
```

Add `import { contractColumns } from "@hbfs-grid/core/testing";` and `import { InMemoryAdapter, type ContractRow } from "@hbfs-grid/core";` as needed (note: `ContractRow` comes from `@hbfs-grid/core/testing`, `InMemoryAdapter` from `@hbfs-grid/core`).

- [ ] **Step 3: Add the `@hbfs-grid/adapter-kit/testing` alias to `vitest.config.ts`.**

In `vitest.config.ts`, extend `workspaceAlias` (the consumer-facing path `@hbfs-grid/adapter-kit/testing` must resolve in tests that import it by package name; intra-package tests use relative paths so this is forward-looking for REST):

```ts
const workspaceAlias = {
  "@hbfs-grid/core/testing": resolve("packages/core/src/testing/index.ts"),
  "@hbfs-grid/core": resolve("packages/core/src/index.ts"),
  "@hbfs-grid/react": resolve("packages/react/src/index.ts"),
  "@hbfs-grid/base-ui": resolve("packages/base-ui/src/index.ts"),
  "@hbfs-grid/adapter-kit/testing": resolve("packages/adapter-kit/src/testing/index.ts"),
  "@hbfs-grid/adapter-kit": resolve("packages/adapter-kit/src/index.ts"),
};
```

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-kit/src/testing/contract-server.test.ts`

Expected: PASS — the re-export smoke registration is green.

- [ ] **Step 5: Add `adapter-kit` to the Vitest node project glob if needed.**

The existing node project includes `packages/**/*.test.ts`, so `adapter-kit` is already covered. Confirm by running the full node suite:

Run: `bun run test`

Expected: PASS across all projects.

- [ ] **Step 6: Commit.**

Commit: `test(adapter-kit): re-export contract suite from /testing`

---

### Task 13: REST package scaffolding + request plan

**Files:**

- Modify: `packages/adapter-rest/package.json`
- Modify: `packages/adapter-rest/README.md`
- Create: `packages/adapter-rest/src/request-plan.ts`
- Test: `packages/adapter-rest/src/request-plan.test.ts`

- [ ] **Step 1: Add deps to `packages/adapter-rest/package.json`.**

Add a `dependencies` block (the existing build script stays):

```json
  "dependencies": {
    "@hbfs-grid/adapter-kit": "workspace:*",
    "@hbfs-grid/core": "workspace:*"
  }
```

Change the `build` script to match the HBFS_GRID_TSDOWN_PACKAGE convention so dts builds against workspace deps:

```json
    "build": "cd ../.. && HBFS_GRID_TSDOWN_PACKAGE=adapter-rest bun run build:packages"
```

- [ ] **Step 2: Update `packages/adapter-rest/README.md`.**

```md
# @hbfs-grid/adapter-rest

Generic REST adapter for `@hbfs-grid`, built on `@hbfs-grid/adapter-kit`. Translates a
`Query` into a `RequestPlan` (GET for offset/sort, POST when a filter is present
or the URL exceeds a configurable cap), calls `fetch`, and normalizes the
response. The filter encoder, request planner, response mapper, `fetch`
implementation, and header resolver are all overridable seams.

Tier: optional adapter. Depends on `@hbfs-grid/core` + `@hbfs-grid/adapter-kit` types only.
```

- [ ] **Step 3: Run install.**

Run: `bun install`

Expected: `@hbfs-grid/adapter-rest` now resolves `@hbfs-grid/adapter-kit`.

- [ ] **Step 4: Write failing request-plan tests.**

Create `packages/adapter-rest/src/request-plan.test.ts`:

```ts
import { Operator, type FilterExpr, type Query } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import { defaultEncodeFilter, flattenFilterParams, planRequest } from "./request-plan";

interface Row {
  id: string;
  status: string;
  amount: number;
}

const ctx = {
  url: "http://api/rows",
  encodeFilter: defaultEncodeFilter as (f: FilterExpr<Row>) => unknown,
  urlLengthCap: 2000,
};

describe("planRequest", () => {
  it("uses GET with query params for an offset+sort query", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 10, limit: 5 },
      sort: [{ field: "amount", direction: "desc" }],
    };
    const plan = planRequest(query, ctx);
    expect(plan.method).toBe("GET");
    const url = new URL(plan.url);
    expect(url.searchParams.get("offset")).toBe("10");
    expect(url.searchParams.get("limit")).toBe("5");
    expect(url.searchParams.get("sort")).toBe("amount:desc");
    expect(plan.body).toBeUndefined();
  });

  it("uses POST with a JSON body when a filter is present", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 5 },
      filter: { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
    };
    const plan = planRequest(query, ctx);
    expect(plan.method).toBe("POST");
    expect(plan.headers?.["content-type"]).toBe("application/json");
    const body = JSON.parse(plan.body ?? "{}") as Query<Row>;
    expect(body.filter).toEqual(query.filter);
    expect(body.range).toEqual(query.range);
  });

  it("falls back to POST when the GET URL would exceed the cap", () => {
    const query: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 5 },
      sort: [{ field: "amount", direction: "asc" }],
    };
    const plan = planRequest(query, { ...ctx, urlLengthCap: 10 });
    expect(plan.method).toBe("POST");
  });
});

describe("flattenFilterParams", () => {
  it("flattens a single predicate into dotted params", () => {
    const filter: FilterExpr<Row> = {
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "break" },
    };
    expect(flattenFilterParams(filter)).toEqual({ "filter.status.eq": "break" });
  });
});
```

- [ ] **Step 5: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-rest/src/request-plan.test.ts`

Expected: FAIL — `./request-plan` does not exist.

- [ ] **Step 6: Implement the request planner.**

Create `packages/adapter-rest/src/request-plan.ts`:

```ts
import type { FilterExpr, Predicate, Query, SortClause } from "@hbfs-grid/core";

export interface RequestPlan {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface PlanRequestContext<TRow> {
  url: string;
  encodeFilter: (filter: FilterExpr<TRow>) => unknown;
  urlLengthCap: number;
}

/** Default filter encoder: pass the filter tree through verbatim into the POST body. */
export const defaultEncodeFilter = <TRow>(filter: FilterExpr<TRow>): unknown => filter;

const encodeSort = <TRow>(sort: readonly SortClause<TRow>[]): string =>
  sort.map((clause) => `${String(clause.field)}:${clause.direction}`).join(",");

const buildGetUrl = <TRow>(query: Query<TRow>, baseUrl: string): string => {
  const url = new URL(baseUrl);
  const params = url.searchParams;
  if (query.range.kind === "offset") {
    params.set("offset", String(query.range.offset));
    params.set("limit", String(query.range.limit));
  } else {
    if (query.range.cursor) params.set("cursor", query.range.cursor);
    params.set("direction", query.range.direction);
    params.set("limit", String(query.range.limit));
  }
  if (query.sort?.length) {
    params.set("sort", encodeSort(query.sort));
  }
  return url.toString();
};

/**
 * Default request strategy: GET for offset/sort queries that fit the URL cap,
 * POST (with a JSON-encoded Query + encoded filter) when a filter is present,
 * a group/aggregation query is issued, or the GET URL would exceed the cap.
 */
export const planRequest = <TRow>(
  query: Query<TRow>,
  ctx: PlanRequestContext<TRow>,
): RequestPlan => {
  const needsPost =
    query.filter !== undefined || !!query.groupBy?.length || !!query.aggregations?.length;

  if (!needsPost) {
    const url = buildGetUrl(query, ctx.url);
    if (url.length <= ctx.urlLengthCap) {
      return { method: "GET", url };
    }
  }

  const body: Record<string, unknown> = { range: query.range };
  if (query.filter !== undefined) body.filter = ctx.encodeFilter(query.filter);
  if (query.sort?.length) body.sort = query.sort;
  if (query.groupBy?.length) body.groupBy = query.groupBy;
  if (query.aggregations?.length) body.aggregations = query.aggregations;

  return {
    method: "POST",
    url: ctx.url,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
};

const predicateToParam = <TRow>(predicate: Predicate<TRow>): [string, string] => {
  const value = predicate.value === undefined ? "" : String(predicate.value);
  return [`filter.${String(predicate.field)}.${predicate.op}`, value];
};

/**
 * Opt-in helper: flatten a (single-predicate or shallow-and) filter tree into
 * dotted query parameters, for backends that prefer flat params over a JSON body.
 * Nested or/not branches are not flattened (callers should fall back to the body).
 */
export const flattenFilterParams = <TRow>(filter: FilterExpr<TRow>): Record<string, string> => {
  const params: Record<string, string> = {};
  const visit = (node: FilterExpr<TRow>): void => {
    if (node.kind === "predicate") {
      const [key, value] = predicateToParam(node.predicate);
      params[key] = value;
    } else if (node.kind === "and") {
      for (const child of node.children) visit(child);
    }
  };
  visit(filter);
  return params;
};
```

- [ ] **Step 7: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-rest/src/request-plan.test.ts`

Expected: PASS.

- [ ] **Step 8: Commit.**

Commit: `feat(adapter-rest): add RequestPlan strategy + filter encoders`

---

### Task 14: REST response mapper

**Files:**

- Create: `packages/adapter-rest/src/map-response.ts`
- Test: `packages/adapter-rest/src/map-response.test.ts`

- [ ] **Step 1: Write failing tests.**

Create `packages/adapter-rest/src/map-response.test.ts`:

```ts
import type { Query } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import { defaultMapResponse } from "./map-response";

interface Row {
  id: string;
  amount: number;
}

const flatQuery: Query<Row> = { range: { kind: "offset", offset: 0, limit: 10 } };

describe("defaultMapResponse", () => {
  it("normalizes a flat envelope", () => {
    const result = defaultMapResponse<Row>(
      { rows: [{ id: "1", amount: 10 }], totalCount: 1 },
      flatQuery,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.rows).toEqual([{ id: "1", amount: 10 }]);
      expect(result.value.totalCount).toBe(1);
    }
  });

  it("normalizes a grouped envelope and carries groupCount", () => {
    const groupedQuery: Query<Row> = {
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "amount" }],
    };
    const result = defaultMapResponse<Row>(
      { groups: [{ field: "amount", key: 10, rowCount: 1 }], totalCount: 1, groupCount: 1 },
      groupedQuery,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.groups).toEqual([{ field: "amount", key: 10, rowCount: 1 }]);
      expect(result.value.groupCount).toBe(1);
    }
  });

  it("returns an adapter error when neither rows nor groups are present", () => {
    const result = defaultMapResponse<Row>({ totalCount: 0 }, flatQuery);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("adapter");
  });
});
```

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-rest/src/map-response.test.ts`

Expected: FAIL — `./map-response` does not exist.

- [ ] **Step 3: Implement `defaultMapResponse`.**

Create `packages/adapter-rest/src/map-response.ts`:

```ts
import { err, gridError, ok, type AdapterResult, type Query } from "@hbfs-grid/core";
import type { GroupNode } from "@hbfs-grid/adapter-kit";

export interface RestResponseEnvelope<TRow> {
  rows?: readonly TRow[];
  groups?: readonly GroupNode[];
  totalCount?: number;
  groupCount?: number;
  nextCursor?: string;
  prevCursor?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Default response normalizer: accept either a flat `{ rows }` or grouped
 * `{ groups }` envelope plus optional totalCount/groupCount/cursors. A grouped
 * query expects `groups`; a flat query expects `rows`. Anything else is an
 * adapter contract violation.
 */
export const defaultMapResponse = <TRow>(
  raw: unknown,
  query: Query<TRow>,
): AdapterResult<RestResponseEnvelope<TRow>> => {
  if (!isRecord(raw)) {
    return err(gridError("adapter", "REST response was not an object.", raw));
  }

  const grouped = !!query.groupBy?.length;
  const envelope: RestResponseEnvelope<TRow> = {};

  if (typeof raw.totalCount === "number") envelope.totalCount = raw.totalCount;
  if (typeof raw.groupCount === "number") envelope.groupCount = raw.groupCount;
  if (typeof raw.nextCursor === "string") envelope.nextCursor = raw.nextCursor;
  if (typeof raw.prevCursor === "string") envelope.prevCursor = raw.prevCursor;

  if (grouped) {
    if (!Array.isArray(raw.groups)) {
      return err(gridError("adapter", "Grouped REST response is missing `groups`.", raw));
    }
    envelope.groups = raw.groups as readonly GroupNode[];
    return ok(envelope);
  }

  if (!Array.isArray(raw.rows)) {
    return err(gridError("adapter", "Flat REST response is missing `rows`.", raw));
  }
  envelope.rows = raw.rows as readonly TRow[];
  return ok(envelope);
};
```

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-rest/src/map-response.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit.**

Commit: `feat(adapter-rest): add default response normalizer`

---

### Task 15: `createRestAdapter` factory (on the kit)

**Files:**

- Create: `packages/adapter-rest/src/create-rest-adapter.ts`
- Test: `packages/adapter-rest/src/create-rest-adapter.test.ts`

- [ ] **Step 1: Write failing tests against a stub fetch.**

Create `packages/adapter-rest/src/create-rest-adapter.test.ts`:

```ts
import { Operator, type ColumnDef } from "@hbfs-grid/core";
import { describe, expect, it, vi } from "vitest";
import { createRestAdapter } from "./create-rest-adapter";

interface Row {
  id: string;
  status: string;
  amount: number;
}

const columns: ColumnDef<Row>[] = [
  { id: "status", field: "status", type: "string" },
  { id: "amount", field: "amount", type: "number" },
];

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("createRestAdapter", () => {
  it("GETs an offset query and maps the flat response", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ rows: [{ id: "1", status: "break", amount: 30 }], totalCount: 1 }));
    const adapter = createRestAdapter<Row>({
      url: "http://api/rows",
      columns,
      capabilities: { sorting: { enabled: true }, totalCount: "exact" },
      fetch: fetchImpl,
    });

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "flat") {
      expect(result.value.rows).toEqual([{ id: "1", status: "break", amount: 30 }]);
      expect(result.value.totalCount).toBe(1);
    }
    const [request] = fetchImpl.mock.calls[0] ?? [];
    expect((request as Request).method).toBe("GET");
  });

  it("POSTs a filtered query and applies resolved headers", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ rows: [], totalCount: 0 }));
    const adapter = createRestAdapter<Row>({
      url: "http://api/rows",
      columns,
      capabilities: { filtering: { enabled: true, operators: [Operator.Eq] } },
      headers: () => ({ authorization: "Bearer t" }),
      fetch: fetchImpl,
    });

    await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      filter: { kind: "predicate", predicate: { field: "status", op: Operator.Eq, value: "break" } },
    });

    const [request] = fetchImpl.mock.calls[0] ?? [];
    expect((request as Request).method).toBe("POST");
    expect((request as Request).headers.get("authorization")).toBe("Bearer t");
  });

  it("maps a non-OK HTTP status to a typed GridError", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: "bad" }, 400));
    const adapter = createRestAdapter<Row>({ url: "http://api/rows", columns, fetch: fetchImpl });

    const result = await adapter.getRows({ range: { kind: "offset", offset: 0, limit: 10 } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("validation");
  });

  it("reconstructs grouped responses through the kit", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        groups: [{ field: "status", key: "break", rowCount: 2, aggregations: { sum: 50 } }],
        totalCount: 2,
        groupCount: 1,
      }),
    );
    const adapter = createRestAdapter<Row>({
      url: "http://api/rows",
      columns,
      capabilities: { grouping: { enabled: true }, aggregations: { enabled: true, functions: ["sum"] } },
      fetch: fetchImpl,
    });

    const result = await adapter.getRows({
      range: { kind: "offset", offset: 0, limit: 10 },
      groupBy: [{ field: "status" }],
      aggregations: [{ function: "sum", field: "amount", as: "sum" }],
    });
    expect(result.ok).toBe(true);
    if (result.ok && result.value.kind === "grouped") {
      expect(result.value.groups[0]).toMatchObject({ key: "break", rowCount: 2, aggregations: { sum: 50 } });
    }
  });

  it("short-circuits an already-aborted signal", async () => {
    const fetchImpl = vi.fn();
    const adapter = createRestAdapter<Row>({ url: "http://api/rows", columns, fetch: fetchImpl });
    const controller = new AbortController();
    controller.abort();

    const result = await adapter.getRows(
      { range: { kind: "offset", offset: 0, limit: 10 } },
      { signal: controller.signal },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("aborted");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run and confirm FAIL.**

Run: `bun run test -- packages/adapter-rest/src/create-rest-adapter.test.ts`

Expected: FAIL — `./create-rest-adapter` does not exist.

- [ ] **Step 3: Implement `createRestAdapter`.**

Create `packages/adapter-rest/src/create-rest-adapter.ts`:

```ts
import {
  buildGroupRows,
  composeSignals,
  createCallbackAdapter,
  mapHttpError,
  type CallbackCapabilitiesInput,
} from "@hbfs-grid/adapter-kit";
import {
  err,
  gridError,
  ok,
  type Adapter,
  type AggregationClause,
  type ColumnDef,
  type FilterExpr,
  type GetRowsResponse,
  type GetRowsResult,
  type Query,
} from "@hbfs-grid/core";
import { defaultMapResponse, type RestResponseEnvelope } from "./map-response";
import { defaultEncodeFilter, planRequest, type PlanRequestContext, type RequestPlan } from "./request-plan";

export interface RestAdapterConfig<TRow> {
  url: string;
  columns: readonly ColumnDef<TRow>[];
  capabilities?: CallbackCapabilitiesInput;
  mode?: "offset" | "cursor";
  urlLengthCap?: number;
  fetch?: typeof globalThis.fetch;
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  encodeFilter?: (filter: FilterExpr<TRow>) => unknown;
  planRequest?: (query: Query<TRow>, ctx: PlanRequestContext<TRow>) => RequestPlan;
  mapResponse?: (raw: unknown, query: Query<TRow>) => ReturnType<typeof defaultMapResponse<TRow>>;
  timeoutMs?: number;
}

const toResponse = <TRow>(
  envelope: RestResponseEnvelope<TRow>,
  query: Query<TRow>,
): GetRowsResult<TRow> => {
  const base: { totalCount?: number; nextCursor?: string; prevCursor?: string } = {};
  if (typeof envelope.totalCount === "number") base.totalCount = envelope.totalCount;
  if (envelope.nextCursor) base.nextCursor = envelope.nextCursor;
  if (envelope.prevCursor) base.prevCursor = envelope.prevCursor;

  if (query.groupBy?.length) {
    const aggregationKeys = (query.aggregations ?? []).map(
      (clause: AggregationClause<TRow>) => clause.as,
    );
    const groups = buildGroupRows<TRow>(envelope.groups ?? [], aggregationKeys);
    const response: GetRowsResponse<TRow> = { kind: "grouped", groups, ...base };
    return ok(response);
  }

  const response: GetRowsResponse<TRow> = { kind: "flat", rows: envelope.rows ?? [], ...base };
  return ok(response);
};

export const createRestAdapter = <TRow>(config: RestAdapterConfig<TRow>): Adapter<TRow> => {
  const fetchImpl = config.fetch ?? globalThis.fetch;
  const urlLengthCap = config.urlLengthCap ?? 2000;
  const encodeFilter = config.encodeFilter ?? (defaultEncodeFilter as (f: FilterExpr<TRow>) => unknown);
  const plan = config.planRequest ?? planRequest;
  const mapResponse = config.mapResponse ?? defaultMapResponse;
  const capabilities: CallbackCapabilitiesInput = {
    ...config.capabilities,
    pagination: config.mode ?? config.capabilities?.pagination ?? "offset",
  };

  return createCallbackAdapter<TRow>({
    columns: config.columns,
    capabilities,
    getRows: async (query, ctx) => {
      const requestPlan = plan(query, { url: config.url, encodeFilter, urlLengthCap });
      const resolvedHeaders = config.headers ? await config.headers() : {};
      const headers = { ...resolvedHeaders, ...requestPlan.headers };
      const signal = composeSignals([ctx.signal], config.timeoutMs);

      let httpResponse: Response;
      try {
        const init: RequestInit = { method: requestPlan.method, headers };
        if (requestPlan.body !== undefined) init.body = requestPlan.body;
        if (signal) init.signal = signal;
        httpResponse = await fetchImpl(new Request(requestPlan.url, init));
      } catch (cause) {
        if (ctx.signal?.aborted) {
          return err(gridError("aborted", "The query was aborted."));
        }
        return err(gridError("network", "REST request failed.", cause));
      }

      if (!httpResponse.ok) {
        let body: unknown;
        try {
          body = await httpResponse.json();
        } catch {
          body = undefined;
        }
        return err(mapHttpError({ status: httpResponse.status, statusText: httpResponse.statusText }, body));
      }

      const raw = (await httpResponse.json()) as unknown;
      const mapped = mapResponse(raw, query);
      if (!mapped.ok) {
        return mapped;
      }
      return toResponse(mapped.value, query);
    },
  });
};

export { defaultEncodeFilter, flattenFilterParams } from "./request-plan";
export { defaultMapResponse } from "./map-response";
export type { RequestPlan } from "./request-plan";
export type { RestResponseEnvelope } from "./map-response";
```

Note: `createCallbackAdapter` already short-circuits an aborted signal before invoking `getRows`, satisfying the abort test; the inner `catch` handles aborts that surface mid-flight as a thrown `fetch`.

- [ ] **Step 4: Run and confirm PASS.**

Run: `bun run test -- packages/adapter-rest/src/create-rest-adapter.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit.**

Commit: `feat(adapter-rest): add createRestAdapter on the kit`

---

### Task 16: REST package public entry

**Files:**

- Modify: `packages/adapter-rest/src/index.ts`

- [ ] **Step 1: Write the entry.**

Replace `packages/adapter-rest/src/index.ts`:

```ts
export { createRestAdapter } from "./create-rest-adapter";
export type { RestAdapterConfig } from "./create-rest-adapter";
export { defaultEncodeFilter, flattenFilterParams, planRequest } from "./request-plan";
export type { PlanRequestContext, RequestPlan } from "./request-plan";
export { defaultMapResponse } from "./map-response";
export type { RestResponseEnvelope } from "./map-response";
```

- [ ] **Step 2: Add the `@hbfs-grid/adapter-rest` alias to `vitest.config.ts`.**

Extend `workspaceAlias`:

```ts
  "@hbfs-grid/adapter-rest": resolve("packages/adapter-rest/src/index.ts"),
```

- [ ] **Step 3: Typecheck.**

Run: `bun run typecheck`

Expected: PASS.

- [ ] **Step 4: Commit.**

Commit: `feat(adapter-rest): export public surface`

---

### Task 17: Run the kit contract suite against the REST adapter over the fixture

**Files:**

- Create: `packages/adapter-rest/src/contract.test.ts`

- [ ] **Step 1: Write the contract test.**

Create `packages/adapter-rest/src/contract.test.ts`:

```ts
import { Operator, type ColumnDef } from "@hbfs-grid/core";
import { adapterContract, contractColumns, createContractServer, type ContractRow } from "@hbfs-grid/adapter-kit/testing";
import { createRestAdapter } from "./index";

const server = createContractServer();
const fetchAgainstServer: typeof globalThis.fetch = (input, init) =>
  Promise.resolve(server.fetch(new Request(input as Request | string | URL, init)));

adapterContract(
  "RestAdapter contract (over Hono fixture)",
  () =>
    createRestAdapter<ContractRow>({
      url: "http://fixture/rows",
      columns: contractColumns as ColumnDef<ContractRow>[],
      capabilities: {
        filtering: { enabled: true, operators: [Operator.Eq] },
        sorting: { enabled: true, multi: true },
        grouping: { enabled: true },
        aggregations: { enabled: true, functions: ["sum"] },
        totalCount: "exact",
      },
      fetch: fetchAgainstServer,
    }),
);
```

The fixture's `POST /rows` reads the `Query` from the body; the REST adapter POSTs whenever a filter/group is present and GETs otherwise. Confirm the fixture also accepts GET — the contract's empty-query and sort-only paths use GET.

- [ ] **Step 2: Add a GET handler to the fixture server.**

The contract suite issues GET for offset/sort-only queries. In `packages/adapter-kit/src/testing/contract-server.ts`, add a GET handler that reconstructs a `Query` from search params, beneath the POST handler:

```ts
  app.get("/rows", async (c) => {
    const url = new URL(c.req.url);
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const limit = Number(url.searchParams.get("limit") ?? "0");
    const sortParam = url.searchParams.get("sort");
    const query: Query<ContractRow> = { range: { kind: "offset", offset, limit } };
    if (sortParam) {
      query.sort = sortParam.split(",").map((entry) => {
        const [field, direction] = entry.split(":");
        return { field: field as keyof ContractRow & string, direction: direction === "desc" ? "desc" : "asc" };
      });
    }
    const result = await adapter.getRows(query);
    if (!result.ok) {
      return c.json({ error: result.error }, 400);
    }
    if (result.value.kind === "grouped") {
      return c.json({ groups: result.value.groups.map(toGroupNode), totalCount: result.value.totalCount ?? 0, groupCount: result.value.groups.length });
    }
    return c.json({ rows: result.value.rows, totalCount: result.value.totalCount ?? 0 });
  });
```

This is an additive change to a Task-11 file; it does not change the POST behavior the Task-11 tests assert.

- [ ] **Step 3: Run the REST contract test.**

Run: `bun run test -- packages/adapter-rest/src/contract.test.ts`

Expected: PASS — filtering, sorting, grouping, aggregation blocks all green; the validation block returns early because the REST fixture maps a 400 to a `validation` error (the suite's unsupported-sort-field test expects `validation`). If the fixture returns 200 for an unknown sort field, adjust the fixture's GET/POST handler to surface the InMemory adapter's validation `err` as a 400 (already wired via `c.json({ error }, 400)`).

- [ ] **Step 4: Re-run the kit fixture self-test to confirm no regression.**

Run: `bun run test -- packages/adapter-kit/src/testing/contract-server.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit.**

Commit: `test(adapter-rest): run kit contract suite over Hono fixture`

---

### Task 18: Wire the build config + register packages

**Files:**

- Modify: `tsconfig.json` (root) — confirm `adapter-kit` reference present (Task 2) and `adapter-rest` already referenced.
- Verify: `tsdown.config.ts` auto-detects `adapter-kit` (any `packages/*/src/index.ts`).

- [ ] **Step 1: Build the two adapter packages.**

Run: `HBFS_GRID_TSDOWN_PACKAGE=adapter-kit bun run build:packages`

Expected: `packages/adapter-kit/dist/index.{js,d.ts}` and `packages/adapter-kit/dist/testing/index.{js,d.ts}` produced (tsdown auto-detects the `testing/index.ts` entry via `entriesFor`).

- [ ] **Step 2: Build REST.**

Run: `HBFS_GRID_TSDOWN_PACKAGE=adapter-rest bun run build:packages`

Expected: `packages/adapter-rest/dist/index.{js,d.ts}` produced; no Vitest/Hono bundled into the kit's main `dist/index.js` (Hono only appears under `dist/testing/`).

- [ ] **Step 3: Confirm the kit's main dist has no Hono import.**

Run: `grep -rl "hono" packages/adapter-kit/dist/index.js || echo "clean"`

Expected: `clean` — Hono is confined to `dist/testing/contract-server.js`.

- [ ] **Step 4: Full typecheck + lint + format.**

Run: `bun run typecheck && bun run lint && bun run format`

Expected: all PASS.

- [ ] **Step 5: Commit.**

Commit: `build(adapter-kit,adapter-rest): wire package builds`

---

### Task 19: Runnable `apps/examples` REST example

**Files:**

- Modify: `apps/examples/package.json`
- Create: `apps/examples/src/rest.tsx`
- Modify: `apps/examples/src/main.tsx`

- [ ] **Step 1: Add workspace deps + Hono to `apps/examples/package.json`.**

Add to `dependencies`:

```json
    "@hbfs-grid/adapter-kit": "workspace:*",
    "@hbfs-grid/adapter-rest": "workspace:*",
    "hono": "^4.0.0",
```

- [ ] **Step 2: Install.**

Run: `bun install`

Expected: examples resolves the new packages.

- [ ] **Step 3: Create `apps/examples/src/rest.tsx`.**

This mounts a Grid backed by the REST adapter, whose `fetch` is wired to the in-process Hono fixture so the demo runs with no network. Read `apps/examples/src/basic.tsx` first to match the existing Grid mounting/props pattern, then mirror it. The load-bearing parts are:

```tsx
import { createContractServer, type ContractRow } from "@hbfs-grid/adapter-kit/testing";
import { createRestAdapter } from "@hbfs-grid/adapter-rest";
import { Operator, type ColumnDef } from "@hbfs-grid/core";

const server = createContractServer();
const fetchAgainstFixture: typeof globalThis.fetch = (input, init) =>
  Promise.resolve(server.fetch(new Request(input as Request | string | URL, init)));

const columns: ColumnDef<ContractRow>[] = [
  { id: "status", field: "status", type: "enum", values: ["matched", "break"] },
  { id: "amount", field: "amount", type: "number" },
];

export const restAdapter = createRestAdapter<ContractRow>({
  url: "http://fixture/rows",
  columns,
  capabilities: {
    filtering: { enabled: true, operators: [Operator.Eq] },
    sorting: { enabled: true, multi: true },
    totalCount: "exact",
  },
  fetch: fetchAgainstFixture,
});
```

Render the Grid with `restAdapter` and `getRowId={(row) => row.id}`, matching the props shape `basic.tsx` already uses (controlled or inline per that file). Add a `data-testid="rest-example"` wrapper so Playwright can target it.

- [ ] **Step 4: Register the example in `main.tsx`.**

Read `apps/examples/src/main.tsx`. If it uses a query-param/route switch to pick an example, add a `rest` branch rendering `rest.tsx`'s exported component. If it renders `basic.tsx` directly, gate on `?example=rest` to render the REST example, falling back to `basic`. Keep the change minimal and consistent with the existing pattern.

- [ ] **Step 5: Manually verify the dev server renders rows.**

Run (background): `bun --cwd apps/examples run dev`

Open the Vite dev URL with `?example=rest` (Vite prints the port on start; Playwright runs against `http://127.0.0.1:48317`) and confirm three contract rows render. Stop the dev server.

Note: `apps/examples/src/main.tsx` currently renders `<BasicExample />` directly with no router, so Step 4 must add the `?example=rest` branch in `main.tsx` (reading `new URLSearchParams(location.search).get("example")`) and render the REST example component, falling back to `BasicExample`.

- [ ] **Step 6: Commit.**

Commit: `feat(examples): add REST adapter example over Hono fixture`

---

### Task 20: Playwright coverage for the REST example

**Files:**

- Create: `apps/examples/tests/hbfs-grid-adapter-rest.spec.ts`

- [ ] **Step 1: Write the spec.**

Read an existing spec (e.g. `apps/examples/tests/hbfs-grid-grouping.spec.ts`) for the row-locator + navigation conventions, then create `apps/examples/tests/hbfs-grid-adapter-rest.spec.ts`:

```ts
import { expect, test } from "@playwright/test";

test("renders rows fetched through the REST adapter", async ({ page }) => {
  await page.goto("/?example=rest");

  const grid = page.getByTestId("rest-example");
  await expect(grid).toBeVisible();

  const rows = grid.locator("[data-hbfs-grid-row-id]");
  await expect(rows).toHaveCount(3);
});
```

Adjust the row count/selectors to match the actual DOM if `basic.tsx` reveals a different `data-hbfs-grid-row-id` convention.

- [ ] **Step 2: Run and confirm it exercises the example.**

Run: `bun run test:browser -- --grep "REST adapter"`

Expected: PASS (the dev server starts automatically per `playwright.config.ts`).

- [ ] **Step 3: Commit.**

Commit: `test(examples): add Playwright coverage for REST example`

---

### Task 21: Docs section

**Files:**

- Create: `apps/docs/src/content/adapter-kit-and-rest.md`

- [ ] **Step 1: Write the docs page.**

Create `apps/docs/src/content/adapter-kit-and-rest.md`:

```md
# Adapter Kit & REST Adapter

`hbfs-grid` adapters are written against the bare `Adapter` contract in `@hbfs-grid/core`.
The optional **`@hbfs-grid/adapter-kit`** package supplies the repetitive plumbing so
you don't re-implement it per adapter, and **`@hbfs-grid/adapter-rest`** is a generic
REST adapter built on top of the kit.

## The kit

`createCallbackAdapter({ columns, capabilities, getRows, exportRows?, subscribe? })`
builds an `Adapter` from one callback per operation. Capabilities default to a
conservative read-only, offset-paginated, no-count adapter and are deep-merged
from your input, so you only declare what your backend honors.

Pure helpers (each independently usable):

- `resolveCapabilities(input?)` — conservative capability defaulting.
- `composeSignals(signals, timeoutMs?)` — merge caller signals + an optional
  per-request timeout via `AbortSignal.any` / `AbortSignal.timeout`.
- `mapHttpError(response, body?)` — HTTP status → typed `GridError`
  (4xx → validation, 5xx/408/429 → network).
- `buildGroupRows(nodes, aggregationKeys)` — reconstruct a server group tree into
  the core `GroupRow` projection.
- `rekeyAggregations(raw, clauses)` — map raw aggregation values onto clause `as`
  names with validation.
- `resolveOffsetWindow` / `resolveCursorWindow` + `encodeOffsetCursor` /
  `decodeOffsetCursor` — pagination math.

The capability-gated contract suite and a reusable Hono fixture server over
`contractRows` are re-exported from `@hbfs-grid/adapter-kit/testing` only — they
never load from the runtime entry, keeping Vitest and Hono test-only.

## The REST adapter

```ts
import { createRestAdapter } from "@hbfs-grid/adapter-rest";

const adapter = createRestAdapter({
  url: "/api/rows",
  columns,
  capabilities: { filtering: { enabled: true, operators: ["eq"] }, totalCount: "exact" },
});
```

By default the adapter issues a `GET` for offset/sort queries and a `POST`
(JSON-encoded `Query`) when a filter is present or the GET URL would exceed the
URL-length cap. Every seam is overridable: `encodeFilter`, `planRequest`,
`mapResponse`, `fetch`, `headers`, `mode` (`offset` | `cursor`), `urlLengthCap`,
and `timeoutMs`. XLSX/PDF export and live `subscribe` are optional reference
extensions left to userland via those seams; retry/backoff lives in your `fetch`.
```

- [ ] **Step 2: Commit.**

Commit: `docs: document the adapter kit and REST adapter`

---

### Task 22: Changeset + INDEX + final verification

**Files:**

- Create: `.changeset/phase-sixteen-adapter-kit-rest.md`
- Modify: `docs/plans/INDEX.md`

- [ ] **Step 1: Write the Changeset.**

Create `.changeset/phase-sixteen-adapter-kit-rest.md`:

```md
---
"@hbfs-grid/adapter-kit": minor
"@hbfs-grid/adapter-rest": minor
"@hbfs-grid/core": minor
---

Add `@hbfs-grid/adapter-kit` (createCallbackAdapter + capability defaulting, AbortSignal composition, HTTP-error mapping, group-tree reconstruction, aggregation re-keying, and offset/cursor pagination helpers, with the capability-gated contract suite + Hono fixture server re-exported from `@hbfs-grid/adapter-kit/testing`) and `@hbfs-grid/adapter-rest` (a generic REST adapter built on the kit with an overridable RequestPlan/encodeFilter/mapResponse/fetch/headers strategy). Capability-gate the core adapter-contract suite so it runs each block only when the adapter declares the capability, and export `contractRows`/`contractColumns` as values from `@hbfs-grid/core/testing`.
```

- [ ] **Step 2: Update `docs/plans/INDEX.md`.**

In the status table, set Phase 16 "Plan written" to `- [x]`. Update the package-roster note if it still lists `@hbfs-grid/adapter-devextreme`/`@hbfs-grid/adapter-rest` only — the kit is now a real package. (Read the relevant rows first; make the minimal edit.)

- [ ] **Step 3: Run the full CI gate.**

Run: `bun run lint && bun run typecheck && bun run test`

Expected: all PASS.

- [ ] **Step 4: Run the browser suite for the REST example.**

Run: `bun run test:browser -- --grep "REST adapter"`

Expected: PASS.

- [ ] **Step 5: Format.**

Run: `bun run format`

Expected: PASS (run `bun run format:write` if it reports drift, then re-run `bun run format`).

- [ ] **Step 6: Commit.**

Commit: `chore: changeset + roadmap for phase 16 adapter kit + REST`

---

## Final Verification

Run, in order:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser -- --grep "REST adapter"
HBFS_GRID_TSDOWN_PACKAGE=adapter-kit bun run build:packages
HBFS_GRID_TSDOWN_PACKAGE=adapter-rest bun run build:packages
grep -rl "hono" packages/adapter-kit/dist/index.js || echo "kit main entry is hono-free"
```

Expected:

- `bun run lint`: PASS
- `bun run format`: PASS
- `bun run typecheck`: PASS
- `bun run test`: PASS (core capability-gated suite + kit + REST + REST contract over fixture)
- `bun run test:browser -- --grep "REST adapter"`: PASS
- both builds: PASS, kit main entry hono-free.

## Phase 16 Self-Review Notes

- **T0.5 owned and implemented:** the contract suite is refactored into capability-gated blocks (Task 1, dropping the unconditional `filtering.enabled` assertion at the old line 35), and a reusable Hono fixture server over `contractRows` (Task 11) backs both the REST contract test (Task 17) and the `apps/examples` demo (Task 19). The suite is re-exported from `@hbfs-grid/adapter-kit/testing` only (Task 12), never the main entry (verified hono-free in Task 18).
- **Kit owned and implemented:** `createCallbackAdapter` (Task 9) + capability defaulting (Task 3), `AbortSignal.any`/`.timeout` composition (Task 4), `mapHttpError` (Task 5), aggregation re-keying (Task 6), group-tree→`GroupRow` (Task 7), and offset/cursor pagination (Task 8).
- **REST built on the kit:** `createRestAdapter` (Task 15) composes `createCallbackAdapter`, `composeSignals`, `mapHttpError`, and `buildGroupRows`; it adds `RequestPlan` (Task 13, GET-for-offset/sort, POST-on-filter/URL-cap), default verbatim-JSON `encodeFilter` + opt-in `flattenFilterParams` (Task 13), `mapResponse` (Task 14), `fetch` override + headers resolver, and `offset` default with configurable `cursor` mode (Task 15 `mode`).
- **T0.8 consumed, not re-implemented:** `ExportRequest<TRow>` is imported from `@hbfs-grid/core` in the kit's `createCallbackAdapter` `exportRows` seam (Task 9); the type itself is Phase 15's. If Phase 15 has not landed, Task 9 Step 4 is the blocking point and is recorded as a gap.
- **T0.9 deliberately not implemented here:** `GetRowsResponse.groupCount` runtime split is owned by Phase 17/8; the kit's group helpers and REST `mapResponse`/fixture *carry* `groupCount` through without depending on a core runtime change.
- **Deferred-discipline honored:** dotted fields via `mapRow` (not in scope — left to userland `mapResponse`), XLSX/PDF via `exportRows` seam, retry/backoff via the `fetch` seam, all documented in the docs section (Task 21) rather than implemented.
- **Message-catalog DoD:** this phase introduces no new `HBFSGridMessageKey`s (adapters are headless plumbing with no UI strings), so the catalog-registration DoD is a verified no-op.
- **Placeholder scan:** every code step shows real, compilable code keyed to actual exported symbols (`Adapter`, `Query`, `GetRowsResponse`, `GroupRow`, `GroupChildren`, `GroupScopePart`, `AggregationResult`, `AggregationValue`, `AggregationClause`, `gridError`, `ok`, `err`, `Operator`, `contractRows`, `contractColumns`, `ContractRow`, `InMemoryAdapter`); no "TODO"/"similar to"/"add error handling".
```

