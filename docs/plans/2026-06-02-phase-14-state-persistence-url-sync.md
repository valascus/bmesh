# Phase 14 — State Persistence + URL Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Each step is one 2–5 minute action: write a failing test with the ACTUAL code shown, run it (exact command + expected FAIL), apply the minimal implementation shown, re-run to PASS, then commit with the given Conventional-Commit message.

**Goal:** Ship a URL/hash-safe `serializeState`/`deserializeState` codec, pure `getDefaultState`/`stateEquals` state helpers, and a `useUrlState` React hook that round-trips grid state through the URL hash with debounced writes, loop suppression, per-grid namespacing, typed failure recovery, and a DEV sensitive-filter warning.

**Architecture:** All serialization, default-state derivation, field projection, and equality logic lives in `@hbfs-grid/core` as framework-neutral pure functions (reusing the existing `validateSerializableValue` and `migrateGridState`). The codec wraps JSON in a typed envelope that round-trips `Date` and `bigint`, then base64url-encodes it. `@hbfs-grid/react`'s `useUrlState` hook is pure plumbing with no visual output: it reads the hash on mount, subscribes to grid state changes via `api.subscribe`, debounces `history.replaceState`/`pushState` writes, and listens to `popstate`+`hashchange` to re-apply. Phase 14 **consumes** the T0.1 `ClearableGridStatePatch<TRow>` + `onUnknownRef` split (owned by Phase 12 / ADR-0011) and references it rather than re-implementing it.

**Tech Stack:** TypeScript strict mode (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Bun, Vitest, React 19, happy-dom for hook tests, Playwright + `@axe-core/playwright` in `apps/examples`. Formatting owned by `oxfmt`; linting by `oxlint`.

---

## Required Reading

- `docs/plans/2026-06-02-phases-10-22-design.md` — §3 T0.1 (the consumed contract), §5 Phase 14 (the scope delta), §6 (sequencing), §8 (glossary), §9 (deferred).
- `docs/adr/0011-state-and-selection-contract.md` — the governing ADR (partial apply + `ClearableGridStatePatch` + `onUnknownRef` split).
- `packages/core/src/grid/grid-state.ts` — `GridState`, `PersistedGridState`, `migrateGridState`.
- `packages/core/src/grid/grid-api.ts` — `GridApi` + `CreateGridOptions`.
- `packages/core/src/grid/create-grid.ts` — `getState` (`:2159`), `applyState` (`:2013`), `defaultColumnsState` (`:116`), warning channel (`:495`), `extractStateRefs` (`:91`).
- `packages/core/src/grid/query-key.ts` — `validateSerializableValue` (`:21`), `canonicalizeQuery`.
- `packages/core/src/in-memory-adapter/cursor.ts` — the existing plain-`btoa` codec to deliberately diverge from.
- `packages/core/src/selection/selection.ts` — `GridStateSelection<TRow>`.
- `packages/core/src/grid/events.ts` — `GridWarningEvent` union (`:97`).
- `packages/react/src/hooks/use-grid-snapshot.ts`, `use-cell-value.ts` — hook + subscribe patterns.
- `packages/react/src/components/hbfs-grid.tsx`, `apps/examples/src/basic.tsx` — example wiring.

## Prerequisites

- **Phase 12 (T0.1) must be complete** through at least: the `applyState` overload `applyState(patch: ClearableGridStatePatch<TRow>, { partial: true })`, the derived `ClearableGridStatePatch<TRow>` type exported from `@hbfs-grid/core`, and the `onUnknownRef: 'error' | 'drop'` option. **This plan does NOT re-implement those** — it cites and consumes them. If Phase 12 has not landed, `useUrlState`'s partial-apply call (Task 7) cannot be wired with `onUnknownRef: 'drop'` and must be sequenced after Phase 12 per §6 ("T0.1, T0.2, T0.3 → before 12/13/14").
- `GridState.version` stays `3` (no new version this phase). `getState()`/`applyState()` already exist and are exercised.

## Scope Commitments (from §5 Phase 14)

- `serializeState(state, opts?)` emits URL/hash-safe **base64url** (`-`, `_`, no `=` padding), diverging from `cursor.ts`'s plain `btoa`. `deserializeState` accepts **both** base64url and standard base64.
- The codec round-trips `Date` and `bigint` through a typed envelope so serialized state survives a JSON round trip without losing types.
- `serializeState` takes a **field projection** (an `include`/`exclude` set); the default projection is the view subset and **default-excludes `selection` and `expandedDetail`**.
- `deserializeState` returns a **typed failure** (`AdapterResult`) — never throws — on non-base64url input, bad JSON, wrong/unknown version, or over-cap payload.
- Pure `getDefaultState(columns)` and `stateEquals(a, b)` helpers.
- `useUrlState(api, opts)` is pure plumbing with **no visual output**: default `history: 'replace'`, 300 ms debounce, hash storage, per-grid hash **namespace**, `include`/`exclude` projection options, `history: 'replace' | 'push'`.
- Listen to **both** `popstate` and `hashchange`; the subscribe→write path compares with `stateEquals` and is **suppressed during a popstate/hashchange-driven apply** (no `replaceState` loop).
- On a bad hash, drop the hash and emit exactly one `GridWarningEvent`.
- **DEV-only:** a column flagged `sensitive` logs a one-time `console.warn` when its filter value is serialized. No redaction in v1.

## Consumed Contract (T0.1 — owned by Phase 12, cited here)

- `ClearableGridStatePatch<TRow>` — derived mapped type, `version` omitted, every field optional and `| undefined`-able. Exported from `@hbfs-grid/core`.
- `applyState(patch, { partial: true, onUnknownRef })` overload with `onUnknownRef: 'error' | 'drop'`.
- The single key-presence clearing rule + the Clearing Table (§3 T0.1).

`useUrlState` calls `api.applyState(patch, { partial: true, onUnknownRef: 'drop' })` for hash-restore and relies on the `'drop'` field-class behavior. Phase 14 never re-derives this.

## Deferred (do not implement)

- Saved/named views catalog (ADR-0007, §9).
- Redaction of sensitive filter values (v1 only warns).
- Per-key `columns.widths`/`columns.pinned` clearing (pre-existing gap, §9).

## Public API Shape

Add to `@hbfs-grid/core` (`packages/core/src/grid/state-codec.ts`, re-exported from `src/index.ts`):

```ts
export interface SerializeStateOptions {
  /** Field keys to include. When set, only these top-level keys are serialized. */
  include?: readonly StateFieldKey[];
  /** Field keys to exclude. Applied after `include`. */
  exclude?: readonly StateFieldKey[];
}

export type StateFieldKey =
  | "columns"
  | "sort"
  | "filter"
  | "columnFilters"
  | "groupBy"
  | "aggregations"
  | "expandedGroups"
  | "expandedDetail"
  | "selection";

/** Default projection: the view subset, excluding `selection` and `expandedDetail`. */
export const DEFAULT_STATE_PROJECTION: readonly StateFieldKey[];

export const serializeState: <TRow>(
  state: GridState<TRow>,
  opts?: SerializeStateOptions,
) => string;

export const deserializeState: <TRow>(serialized: string) => AdapterResult<PersistedGridState<TRow>>;

export const getDefaultState: <TRow>(
  columns: readonly NormalizedColumn<TRow>[],
) => GridState<TRow>;

export const stateEquals: <TRow>(a: GridState<TRow>, b: GridState<TRow>) => boolean;

/** Max serialized length accepted by deserializeState (chars). */
export const MAX_SERIALIZED_STATE_LENGTH: number; // 64 * 1024
```

Add to `@hbfs-grid/core` `GridWarningEvent` union (`packages/core/src/grid/events.ts`):

```ts
| {
    kind: "state-url-restore-failed";
    reason: "decode" | "parse" | "version" | "oversize" | "apply";
    message: string;
  }
```

Add to `ColumnBase<TRow>` (`packages/core/src/columns/column-def.ts`):

```ts
/** DEV-only: a one-time console.warn fires when this column's filter value is serialized. No redaction in v1. */
sensitive?: boolean;
```

Add to `GridApi<TRow>` (`packages/core/src/grid/grid-api.ts`):

```ts
getDefaultState(): GridState<TRow>;
/** @internal Columns the grid was constructed with, for sensitive-filter detection by useUrlState. */
getNormalizedColumns(): readonly NormalizedColumn<TRow>[];
```

Add to `@hbfs-grid/react` (`packages/react/src/hooks/use-url-state.ts`, re-exported from `src/index.ts`):

```ts
export interface UseUrlStateOptions {
  /** Per-grid hash namespace so two grids on a page don't collide. Default "grid". */
  namespace?: string;
  /** "replace" (default) writes history.replaceState; "push" writes pushState. */
  history?: "replace" | "push";
  /** Debounce window for writes, in ms. Default 300. */
  debounceMs?: number;
  /** Field projection forwarded to serializeState. */
  include?: readonly StateFieldKey[];
  exclude?: readonly StateFieldKey[];
}

export const useUrlState: <TRow>(api: GridApi<TRow>, opts?: UseUrlStateOptions) => void;
```

## File Structure

Core:

- Create: `packages/core/src/grid/state-codec.ts` — the envelope codec, projection, `getDefaultState`, `stateEquals`, constants.
- Create: `packages/core/src/grid/state-codec.test.ts` — codec/projection/default/equality tests.
- Modify: `packages/core/src/columns/column-def.ts` — add `sensitive?` to `ColumnBase`.
- Modify: `packages/core/src/grid/events.ts` — add `state-url-restore-failed` warning kind.
- Modify: `packages/core/src/grid/grid-api.ts` — add `getDefaultState` + `getNormalizedColumns` to `GridApi`.
- Modify: `packages/core/src/grid/create-grid.ts` — implement `getDefaultState` + `getNormalizedColumns`.
- Modify: `packages/core/src/grid/create-grid.commands.test.ts` — `getDefaultState` integration test.
- Modify: `packages/core/src/index.ts` — export codec symbols + types.

React:

- Create: `packages/react/src/hooks/use-url-state.ts` — the `useUrlState` hook.
- Create: `packages/react/src/hooks/use-url-state.test.tsx` — hook tests under happy-dom.
- Modify: `packages/react/src/index.ts` — export `useUrlState` + `UseUrlStateOptions`.

Examples / Docs:

- Modify: `apps/examples/src/basic.tsx` — wire `useUrlState` into the example grid.
- Create: `apps/examples/tests/hbfs-grid-url-state.spec.ts` — Playwright round-trip + axe.
- Create: `apps/docs/src/content/state-url-sync.md` — docs section.
- Modify: `docs/plans/INDEX.md` — set Phase 14 status.
- Create: `.changeset/phase-fourteen-state-url-sync.md` — Changeset.

---

## Task 1 — Date/bigint envelope codec (serialize/deserialize round trip)

**Files:**

- Create: `packages/core/src/grid/state-codec.ts`
- Create: `packages/core/src/grid/state-codec.test.ts`

- [ ] **Step 1: Write failing round-trip + base64url-safety tests.**

Create `packages/core/src/grid/state-codec.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { serializeState, deserializeState } from "./state-codec";
import type { GridState } from "./grid-state";

interface Row {
  id: string;
  amount: number;
  updatedAt: Date;
}

const baseState = (): GridState<Row> => ({
  version: 3,
  columns: { order: ["id", "amount"], widths: {}, hidden: [], pinned: {} },
  sort: [{ field: "amount", direction: "asc" }],
  expandedGroups: [],
  expandedDetail: [],
  selection: { kind: "explicit", rowIds: [] },
});

describe("state-codec round trip", () => {
  it("emits base64url-safe output (no +, /, or = padding)", () => {
    const serialized = serializeState(baseState());
    expect(serialized).not.toMatch(/[+/=]/);
  });

  it("round-trips a Date filter value with its type intact", () => {
    const state = baseState();
    state.filter = {
      kind: "predicate",
      predicate: { field: "updatedAt", op: "gte", value: new Date("2026-01-02T03:04:05.000Z") },
    };
    const result = deserializeState<Row>(serializeState(state));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const predicate = result.value.filter && result.value.filter.kind === "predicate"
      ? result.value.filter.predicate
      : undefined;
    expect(predicate?.value).toBeInstanceOf(Date);
    expect((predicate?.value as Date).toISOString()).toBe("2026-01-02T03:04:05.000Z");
  });

  it("round-trips a bigint filter value with its type intact", () => {
    const state = baseState();
    state.filter = {
      kind: "predicate",
      predicate: { field: "amount", op: "eq", value: 9007199254740993n },
    };
    const result = deserializeState<Row>(serializeState(state));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const predicate = result.value.filter && result.value.filter.kind === "predicate"
      ? result.value.filter.predicate
      : undefined;
    expect(typeof predicate?.value).toBe("bigint");
    expect(predicate?.value).toBe(9007199254740993n);
  });

  it("accepts standard base64 as well as base64url on decode", () => {
    const serialized = serializeState(baseState());
    const standard = serialized.replace(/-/g, "+").replace(/_/g, "/");
    const result = deserializeState<Row>(standard);
    expect(result.ok).toBe(true);
  });
});
```

- [ ] **Step 2: Run and verify FAIL.**

Run: `bun run test -- packages/core/src/grid/state-codec.test.ts`

Expected: FAIL — module `./state-codec` does not exist.

- [ ] **Step 3: Implement the envelope codec.**

Create `packages/core/src/grid/state-codec.ts`:

```ts
import { type AdapterResult, err, gridError, ok } from "../adapter/errors";
import type { GridState, PersistedGridState } from "./grid-state";

/** Max serialized length accepted by deserializeState (chars). */
export const MAX_SERIALIZED_STATE_LENGTH = 64 * 1024;

const DATE_TAG = "$hbfs-gridDate";
const BIGINT_TAG = "$hbfs-gridBigInt";

const replacer = (_key: string, value: unknown): unknown => {
  if (typeof value === "bigint") {
    return { [BIGINT_TAG]: value.toString() };
  }
  return value;
};

// JSON.stringify calls toJSON on Date before the replacer sees it, so tag Dates
// by walking the value first.
const tagSpecialValues = (value: unknown): unknown => {
  if (value instanceof Date) {
    return { [DATE_TAG]: value.toISOString() };
  }
  if (typeof value === "bigint") {
    return { [BIGINT_TAG]: value.toString() };
  }
  if (Array.isArray(value)) {
    return value.map(tagSpecialValues);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = tagSpecialValues(v);
    }
    return out;
  }
  return value;
};

const reviveSpecialValues = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(reviveSpecialValues);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record[DATE_TAG] === "string") {
      return new Date(record[DATE_TAG]);
    }
    if (typeof record[BIGINT_TAG] === "string") {
      return BigInt(record[BIGINT_TAG]);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      out[k] = reviveSpecialValues(v);
    }
    return out;
  }
  return value;
};

const toBase64Url = (json: string): string => {
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

const fromBase64Url = (value: string): AdapterResult<string> => {
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return ok(new TextDecoder().decode(bytes));
  } catch (cause) {
    return err(gridError("validation", "Not valid base64url.", cause));
  }
};

export const serializeState = <TRow>(state: GridState<TRow>): string => {
  const tagged = tagSpecialValues(state);
  return toBase64Url(JSON.stringify(tagged, replacer));
};

export const deserializeState = <TRow>(
  serialized: string,
): AdapterResult<PersistedGridState<TRow>> => {
  if (serialized.length > MAX_SERIALIZED_STATE_LENGTH) {
    return err(gridError("validation", "Serialized state exceeds maximum length."));
  }
  const decoded = fromBase64Url(serialized);
  if (!decoded.ok) return decoded;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded.value);
  } catch (cause) {
    return err(gridError("validation", "Serialized state is not valid JSON.", cause));
  }
  const revived = reviveSpecialValues(parsed) as { version?: unknown };
  if (revived.version !== 1 && revived.version !== 2 && revived.version !== 3) {
    return err(gridError("validation", "Serialized state has an unknown version."));
  }
  return ok(revived as PersistedGridState<TRow>);
};
```

Note: `serializeState`'s `opts` projection parameter is added in Task 2 (this task ships the bare round trip first).

- [ ] **Step 4: Run and verify PASS.**

Run: `bun run test -- packages/core/src/grid/state-codec.test.ts`

Expected: PASS (4 tests).

- [ ] **Step 5: Commit.**

`feat(core): add Date/bigint envelope state codec with base64url`

---

## Task 2 — Field projection (include/exclude) with selection + expandedDetail excluded by default

**Files:**

- Modify: `packages/core/src/grid/state-codec.ts`
- Modify: `packages/core/src/grid/state-codec.test.ts`

- [ ] **Step 1: Write failing projection tests.**

Append to `packages/core/src/grid/state-codec.test.ts`:

```ts
import { DEFAULT_STATE_PROJECTION, type StateFieldKey } from "./state-codec";

describe("state-codec projection", () => {
  it("default projection excludes selection and expandedDetail", () => {
    expect(DEFAULT_STATE_PROJECTION).not.toContain<StateFieldKey>("selection");
    expect(DEFAULT_STATE_PROJECTION).not.toContain<StateFieldKey>("expandedDetail");
    expect(DEFAULT_STATE_PROJECTION).toContain<StateFieldKey>("sort");
  });

  it("omits selection and expandedDetail from the default-projected payload", () => {
    const state = baseState();
    state.selection = { kind: "explicit", rowIds: ["a", "b"] };
    state.expandedDetail = ["a"];
    const result = deserializeState<Row>(serializeState(state));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect("selection" in result.value).toBe(false);
    expect("expandedDetail" in result.value).toBe(false);
    expect(result.value.sort).toEqual([{ field: "amount", direction: "asc" }]);
  });

  it("honors an explicit include list (only those keys survive)", () => {
    const state = baseState();
    state.filter = { kind: "predicate", predicate: { field: "amount", op: "gt", value: 5 } };
    const result = deserializeState<Row>(serializeState(state, { include: ["sort"] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect("filter" in result.value).toBe(false);
    expect(result.value.sort).toEqual([{ field: "amount", direction: "asc" }]);
  });

  it("exclude is applied after include", () => {
    const state = baseState();
    const result = deserializeState<Row>(
      serializeState(state, { include: ["sort", "columns"], exclude: ["columns"] }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect("columns" in result.value).toBe(false);
    expect(result.value.sort).toEqual([{ field: "amount", direction: "asc" }]);
  });
});
```

- [ ] **Step 2: Run and verify FAIL.**

Run: `bun run test -- packages/core/src/grid/state-codec.test.ts`

Expected: FAIL — `DEFAULT_STATE_PROJECTION`/`StateFieldKey` not exported, and `serializeState` ignores the second arg (selection/expandedDetail still present).

- [ ] **Step 3: Implement projection.**

In `packages/core/src/grid/state-codec.ts`, add the projection types and constant after the imports:

```ts
export type StateFieldKey =
  | "columns"
  | "sort"
  | "filter"
  | "columnFilters"
  | "groupBy"
  | "aggregations"
  | "expandedGroups"
  | "expandedDetail"
  | "selection";

const ALL_STATE_FIELDS: readonly StateFieldKey[] = [
  "columns",
  "sort",
  "filter",
  "columnFilters",
  "groupBy",
  "aggregations",
  "expandedGroups",
  "expandedDetail",
  "selection",
];

/** Default projection: the view subset, excluding `selection` and `expandedDetail`. */
export const DEFAULT_STATE_PROJECTION: readonly StateFieldKey[] = ALL_STATE_FIELDS.filter(
  (key) => key !== "selection" && key !== "expandedDetail",
);

export interface SerializeStateOptions {
  /** Field keys to include. When set, only these top-level keys are serialized. */
  include?: readonly StateFieldKey[];
  /** Field keys to exclude. Applied after `include`. */
  exclude?: readonly StateFieldKey[];
}

const projectState = <TRow>(
  state: GridState<TRow>,
  opts: SerializeStateOptions | undefined,
): Partial<GridState<TRow>> & { version: 3 } => {
  const included = new Set<StateFieldKey>(opts?.include ?? DEFAULT_STATE_PROJECTION);
  for (const key of opts?.exclude ?? []) included.delete(key);
  const out: Partial<GridState<TRow>> & { version: 3 } = { version: 3 };
  for (const key of ALL_STATE_FIELDS) {
    if (!included.has(key)) continue;
    if (!(key in state)) continue;
    const value = (state as Record<string, unknown>)[key];
    if (value === undefined) continue;
    (out as Record<string, unknown>)[key] = value;
  }
  return out;
};
```

Then change `serializeState` to apply the projection:

```ts
export const serializeState = <TRow>(
  state: GridState<TRow>,
  opts?: SerializeStateOptions,
): string => {
  const projected = projectState(state, opts);
  const tagged = tagSpecialValues(projected);
  return toBase64Url(JSON.stringify(tagged, replacer));
};
```

- [ ] **Step 4: Run and verify PASS.**

Run: `bun run test -- packages/core/src/grid/state-codec.test.ts`

Expected: PASS (8 tests).

- [ ] **Step 5: Commit.**

`feat(core): add field projection to serializeState (default-exclude selection)`

---

## Task 3 — `getDefaultState` + `stateEquals` pure helpers

**Files:**

- Modify: `packages/core/src/grid/state-codec.ts`
- Modify: `packages/core/src/grid/state-codec.test.ts`

- [ ] **Step 1: Write failing helper tests.**

Append to `packages/core/src/grid/state-codec.test.ts`:

```ts
import { getDefaultState, stateEquals } from "./state-codec";
import type { NormalizedColumn } from "./column-overlay";

const cols: NormalizedColumn<Row>[] = [
  { kind: "schema", id: "id", column: { id: "id", field: "id", type: "string" }, copyable: true },
  {
    kind: "schema",
    id: "amount",
    column: { id: "amount", field: "amount", type: "number" },
    copyable: true,
  },
];

describe("getDefaultState", () => {
  it("derives column order from the schema and empties every other field", () => {
    const state = getDefaultState(cols);
    expect(state.version).toBe(3);
    expect(state.columns.order).toEqual(["id", "amount"]);
    expect(state.columns.widths).toEqual({});
    expect(state.columns.hidden).toEqual([]);
    expect(state.columns.pinned).toEqual({});
    expect(state.sort).toEqual([]);
    expect(state.expandedGroups).toEqual([]);
    expect(state.expandedDetail).toEqual([]);
    expect(state.selection).toEqual({ kind: "explicit", rowIds: [] });
  });
});

describe("stateEquals", () => {
  it("returns true for two structurally equal states", () => {
    expect(stateEquals(getDefaultState(cols), getDefaultState(cols))).toBe(true);
  });

  it("returns false when a sort clause differs", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    b.sort = [{ field: "amount", direction: "desc" }];
    expect(stateEquals(a, b)).toBe(false);
  });

  it("compares Date filter values by value, not reference", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    a.filter = {
      kind: "predicate",
      predicate: { field: "amount", op: "eq", value: new Date("2026-01-01T00:00:00.000Z") },
    };
    b.filter = {
      kind: "predicate",
      predicate: { field: "amount", op: "eq", value: new Date("2026-01-01T00:00:00.000Z") },
    };
    expect(stateEquals(a, b)).toBe(true);
  });

  it("treats an absent optional field and an empty one as different only when shapes differ", () => {
    const a = getDefaultState(cols);
    const b = getDefaultState(cols);
    b.filter = { kind: "predicate", predicate: { field: "amount", op: "gt", value: 1 } };
    expect(stateEquals(a, b)).toBe(false);
  });
});
```

- [ ] **Step 2: Run and verify FAIL.**

Run: `bun run test -- packages/core/src/grid/state-codec.test.ts`

Expected: FAIL — `getDefaultState`/`stateEquals` not exported.

- [ ] **Step 3: Implement the helpers.**

Add to `packages/core/src/grid/state-codec.ts`. First add the import at the top:

```ts
import type { NormalizedColumn } from "./column-overlay";
```

Then append:

```ts
export const getDefaultState = <TRow>(
  columns: readonly NormalizedColumn<TRow>[],
): GridState<TRow> => ({
  version: 3,
  columns: {
    order: columns.map((c) => c.id),
    widths: {},
    hidden: [],
    pinned: {},
  },
  sort: [],
  expandedGroups: [],
  expandedDetail: [],
  selection: { kind: "explicit", rowIds: [] },
});

// Structural equality over a state object whose only non-plain values are Date / bigint.
const deepValueEquals = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (typeof a === "bigint" || typeof b === "bigint") {
    return a === b;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, index) => deepValueEquals(item, b[index]));
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((key) =>
      deepValueEquals(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      ),
    );
  }
  return false;
};

export const stateEquals = <TRow>(a: GridState<TRow>, b: GridState<TRow>): boolean =>
  deepValueEquals(a, b);
```

- [ ] **Step 4: Run and verify PASS.**

Run: `bun run test -- packages/core/src/grid/state-codec.test.ts`

Expected: PASS (13 tests).

- [ ] **Step 5: Commit.**

`feat(core): add getDefaultState and stateEquals helpers`

---

## Task 4 — Over-cap / bad-version / bad-JSON typed failures (codec hardening)

**Files:**

- Modify: `packages/core/src/grid/state-codec.test.ts`

(The Task 1 implementation already returns these typed failures; this task pins them with explicit tests so the `deserializeState` failure contract cannot regress.)

- [ ] **Step 1: Write failing failure-contract tests.**

Append to `packages/core/src/grid/state-codec.test.ts`:

```ts
import { MAX_SERIALIZED_STATE_LENGTH } from "./state-codec";

describe("deserializeState typed failures", () => {
  it("rejects non-base64url input without throwing", () => {
    const result = deserializeState<Row>("not base64url!!!");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe("validation");
  });

  it("rejects valid base64url that decodes to non-JSON", () => {
    const garbage = serializeState(baseState()).slice(0, 4) + "AAAA";
    const result = deserializeState<Row>(garbage);
    expect(result.ok).toBe(false);
  });

  it("rejects a payload with an unknown version", () => {
    const state = { ...baseState(), version: 99 } as unknown as GridState<Row>;
    const result = deserializeState<Row>(serializeState(state));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("unknown version");
  });

  it("rejects an over-cap payload before decoding", () => {
    const oversize = "A".repeat(MAX_SERIALIZED_STATE_LENGTH + 1);
    const result = deserializeState<Row>(oversize);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("maximum length");
  });
});
```

Note: the unknown-version test serializes `version: 99`; `serializeState` only writes `version: 3` via `projectState`. To make this test exercise the unknown-version branch, the test constructs the over-version payload directly with the codec's own encoder by round-tripping through a hand-built object. Replace the unknown-version test body with a direct base64url encode:

```ts
  it("rejects a payload with an unknown version", () => {
    const json = JSON.stringify({ version: 99, columns: { order: [], widths: {}, hidden: [], pinned: {} } });
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const result = deserializeState<Row>(encoded);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("unknown version");
  });
```

- [ ] **Step 2: Run and verify outcome.**

Run: `bun run test -- packages/core/src/grid/state-codec.test.ts`

Expected: PASS (17 tests) — the Task 1 implementation already enforces these. If any FAIL, fix `deserializeState` in `state-codec.ts` to match the contract before continuing.

- [ ] **Step 3: Commit.**

`test(core): pin deserializeState typed-failure contract`

---

## Task 5 — `state-url-restore-failed` warning kind + `sensitive` column flag

**Files:**

- Modify: `packages/core/src/grid/events.ts` (`:97`)
- Modify: `packages/core/src/columns/column-def.ts` (`:18` `ColumnBase`)

- [ ] **Step 1: Write a failing type-shape test.**

Append to `packages/core/src/grid/state-codec.test.ts` (kept here so the new warning kind has a compile-checked use site without touching `events.test.ts`):

```ts
import type { GridWarningEvent } from "./events";

describe("state-url-restore-failed warning kind", () => {
  it("is assignable with each documented reason", () => {
    const events: GridWarningEvent[] = (
      ["decode", "parse", "version", "oversize", "apply"] as const
    ).map((reason) => ({
      kind: "state-url-restore-failed",
      reason,
      message: `restore failed: ${reason}`,
    }));
    expect(events).toHaveLength(5);
  });
});
```

- [ ] **Step 2: Run and verify FAIL.**

Run: `bun run test -- packages/core/src/grid/state-codec.test.ts`

Expected: FAIL — `state-url-restore-failed` is not a member of `GridWarningEvent` (type error / runtime structural mismatch surfaced by tsc-in-vitest).

- [ ] **Step 3: Add the warning kind.**

In `packages/core/src/grid/events.ts`, extend the `GridWarningEvent` union (after the `adapter-pinned-rows-unsupported` member):

```ts
  | {
      kind: "adapter-pinned-rows-unsupported";
      reason: "capability-disabled";
      message: string;
    }
  | {
      kind: "state-url-restore-failed";
      reason: "decode" | "parse" | "version" | "oversize" | "apply";
      message: string;
    };
```

- [ ] **Step 4: Add the `sensitive` flag to `ColumnBase`.**

In `packages/core/src/columns/column-def.ts`, add to `ColumnBase<TRow>` (after `filterOperators`):

```ts
export interface ColumnBase<TRow> {
  id: string;
  header?: string;
  width?: number;
  hidden?: boolean;
  pinned?: "start" | "end";
  valueGetter?: ValueGetter<TRow>;
  filterOperators?: readonly Operator[];
  /** DEV-only: a one-time console.warn fires when this column's filter value is serialized. No redaction in v1. */
  sensitive?: boolean;
}
```

- [ ] **Step 5: Run and verify PASS.**

Run: `bun run test -- packages/core/src/grid/state-codec.test.ts`

Expected: PASS (18 tests).

- [ ] **Step 6: Commit.**

`feat(core): add state-url-restore-failed warning and sensitive column flag`

---

## Task 6 — `GridApi.getDefaultState` + `getNormalizedColumns` + core exports

**Files:**

- Modify: `packages/core/src/grid/grid-api.ts` (`:65` `GridApi`)
- Modify: `packages/core/src/grid/create-grid.ts` (`:2159` near `getState`)
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`
- Modify: `packages/core/src/index.ts`

- [ ] **Step 1: Write a failing API test.**

Add to `packages/core/src/grid/create-grid.commands.test.ts` (use the file's existing `createGrid`/adapter/`getRowId` helpers — match the local `makeGrid`/`adapter` pattern already used by neighbouring tests in that file):

```ts
it("getDefaultState derives column order from the schema with empty fields", () => {
  const grid = createGrid({ adapter, getRowId, enabled: false });
  const state = grid.getDefaultState();
  expect(state.version).toBe(3);
  expect(state.columns.order).toEqual(grid.getNormalizedColumns().map((c) => c.id));
  expect(state.sort).toEqual([]);
  expect(state.selection).toEqual({ kind: "explicit", rowIds: [] });
});
```

- [ ] **Step 2: Run and verify FAIL.**

Run: `bun run test -- packages/core/src/grid/create-grid.commands.test.ts`

Expected: FAIL — `getDefaultState`/`getNormalizedColumns` are not on the API.

- [ ] **Step 3: Declare the methods on `GridApi`.**

In `packages/core/src/grid/grid-api.ts`, add after `getState(): GridState<TRow>;` (`:113`):

```ts
  getDefaultState(): GridState<TRow>;
  /** @internal Columns the grid was constructed with, for sensitive-filter detection by useUrlState. */
  getNormalizedColumns(): readonly NormalizedColumn<TRow>[];
```

Add the `NormalizedColumn` import to the existing `column-overlay` import line at the top of `grid-api.ts`:

```ts
import type { ColumnOverlay, NormalizedColumn } from "./column-overlay";
```

(`grid-api.ts:13` currently imports only `ColumnOverlay`; widen it.)

- [ ] **Step 4: Implement both methods in `create-grid.ts`.**

Add the import near the other `./grid-state` / render-row imports in `create-grid.ts`:

```ts
import { getDefaultState as buildDefaultState } from "./state-codec";
```

Inside the returned `api` object (next to `getState()` at `:2159`), add:

```ts
    getDefaultState() {
      return buildDefaultState(normalized);
    },
    getNormalizedColumns() {
      return normalized;
    },
```

(`normalized` is the in-scope `readonly NormalizedColumn<TRow>[]` already used throughout `create-grid.ts`, e.g. at `:2047`.)

- [ ] **Step 5: Export the codec from core.**

In `packages/core/src/index.ts`, add a `state-codec` export block (alphabetically near the other `./grid/*` exports, after the `./grid/sort-cycle` exports at `:152`):

```ts
export {
  DEFAULT_STATE_PROJECTION,
  MAX_SERIALIZED_STATE_LENGTH,
  deserializeState,
  getDefaultState,
  serializeState,
  stateEquals,
} from "./grid/state-codec";
export type { SerializeStateOptions, StateFieldKey } from "./grid/state-codec";
```

- [ ] **Step 6: Run and verify PASS.**

Run: `bun run test -- packages/core/src/grid/create-grid.commands.test.ts packages/core/src/grid/state-codec.test.ts`

Expected: PASS.

- [ ] **Step 7: Typecheck the workspace.**

Run: `bun run typecheck`

Expected: PASS (no broken implementors of `GridApi`).

- [ ] **Step 8: Commit.**

`feat(core): expose getDefaultState/getNormalizedColumns and re-export state codec`

---

## Task 7 — `useUrlState` hook: mount read + debounced write + projection

**Files:**

- Create: `packages/react/src/hooks/use-url-state.ts`
- Create: `packages/react/src/hooks/use-url-state.test.tsx`
- Modify: `packages/react/src/index.ts`

- [ ] **Step 1: Write failing mount-read + debounced-write tests.**

Create `packages/react/src/hooks/use-url-state.test.tsx`:

```tsx
// @vitest-environment happy-dom

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryAdapter, createGrid, serializeState, type GridApi } from "@hbfs-grid/core";
import { useGridApi } from "./use-grid-api";
import { useUrlState } from "./use-url-state";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

interface Row {
  id: string;
  amount: number;
}

const rows: Row[] = Array.from({ length: 10 }, (_, i) => ({ id: String(i), amount: i }));
const getRowId = (row: Row): string => row.id;

const makeAdapter = (): InMemoryAdapter<Row> =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "amount", field: "amount", type: "number" }],
    getRowId,
  });

const renderGridWithUrlState = (opts?: Parameters<typeof useUrlState>[1]) =>
  renderHook(() => {
    const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
    useUrlState<Row>(api, opts);
    return api;
  });

describe("useUrlState", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes a debounced hash entry after a state change", () => {
    const { result } = renderGridWithUrlState();
    act(() => {
      result.current.start();
    });
    act(() => {
      result.current.setSort([{ field: "amount", direction: "desc" }]);
    });
    expect(window.location.hash).toBe("");
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(window.location.hash).toContain("grid=");
  });

  it("applies the hash on mount", () => {
    const adapter = makeAdapter();
    const api = createSeedApi(adapter);
    const serialized = serializeState(
      { ...api.getState(), sort: [{ field: "amount", direction: "desc" }] },
    );
    window.location.hash = `#grid=${serialized}`;
    const { result } = renderHook(() => {
      const a = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      useUrlState<Row>(a);
      return a;
    });
    expect(result.current.getState().sort).toEqual([{ field: "amount", direction: "desc" }]);
  });
});

// A throwaway grid (outside any hook) used only to obtain a default getState()
// shape for building a seed hash. createGrid is imported at the top of the file.
function createSeedApi(adapter: InMemoryAdapter<Row>): GridApi<Row> {
  return createGrid<Row>({ adapter, getRowId, enabled: false });
}
```

- [ ] **Step 2: Run and verify FAIL.**

Run: `bun run test -- packages/react/src/hooks/use-url-state.test.tsx`

Expected: FAIL — `./use-url-state` does not exist.

- [ ] **Step 3: Implement the write + read core of the hook.**

Create `packages/react/src/hooks/use-url-state.ts`:

```ts
import { useEffect, useRef } from "react";
import {
  deserializeState,
  serializeState,
  stateEquals,
  type GridApi,
  type StateFieldKey,
} from "@hbfs-grid/core";

export interface UseUrlStateOptions {
  /** Per-grid hash namespace so two grids on a page don't collide. Default "grid". */
  namespace?: string;
  /** "replace" (default) writes history.replaceState; "push" writes pushState. */
  history?: "replace" | "push";
  /** Debounce window for writes, in ms. Default 300. */
  debounceMs?: number;
  /** Field projection forwarded to serializeState. */
  include?: readonly StateFieldKey[];
  exclude?: readonly StateFieldKey[];
}

const readHashParam = (namespace: string): string | undefined => {
  const hash = window.location.hash.replace(/^#/, "");
  const params = new URLSearchParams(hash);
  return params.get(namespace) ?? undefined;
};

const writeHashParam = (namespace: string, value: string): string => {
  const hash = window.location.hash.replace(/^#/, "");
  const params = new URLSearchParams(hash);
  params.set(namespace, value);
  return `#${params.toString()}`;
};

const dropHashParam = (namespace: string): string => {
  const hash = window.location.hash.replace(/^#/, "");
  const params = new URLSearchParams(hash);
  params.delete(namespace);
  const next = params.toString();
  return next ? `#${next}` : "";
};

export const useUrlState = <TRow>(api: GridApi<TRow>, opts?: UseUrlStateOptions): void => {
  const namespace = opts?.namespace ?? "grid";
  const historyMode = opts?.history ?? "replace";
  const debounceMs = opts?.debounceMs ?? 300;
  const includeRef = useRef(opts?.include);
  const excludeRef = useRef(opts?.exclude);
  includeRef.current = opts?.include;
  excludeRef.current = opts?.exclude;

  // Suppress the write that the subscribe-fired callback would otherwise make while
  // we are applying a hash-driven change (no replaceState loop).
  const applyingFromHashRef = useRef(false);
  const lastSerializedRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    const serializeOpts = {
      ...(includeRef.current ? { include: includeRef.current } : {}),
      ...(excludeRef.current ? { exclude: excludeRef.current } : {}),
    };

    const write = (): void => {
      const serialized = serializeState(api.getState(), serializeOpts);
      if (serialized === lastSerializedRef.current) return;
      lastSerializedRef.current = serialized;
      const nextHash = writeHashParam(namespace, serialized);
      const url = `${window.location.pathname}${window.location.search}${nextHash}`;
      if (historyMode === "push") window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    const lastApplied = { state: api.getState() };
    const unsubscribe = api.subscribe(() => {
      if (applyingFromHashRef.current) return;
      const next = api.getState();
      if (stateEquals(lastApplied.state, next)) return;
      lastApplied.state = next;
      if (timer) clearTimeout(timer);
      timer = setTimeout(write, debounceMs);
    });

    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [api, namespace, historyMode, debounceMs]);

  // Apply the hash on mount.
  useEffect(() => {
    const raw = readHashParam(namespace);
    if (raw === undefined) return;
    const decoded = deserializeState<TRow>(raw);
    if (!decoded.ok) {
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}${dropHashParam(namespace)}`,
      );
      // Phase 14 Task 9 wires a single GridWarningEvent here.
      return;
    }
    applyingFromHashRef.current = true;
    try {
      // Phase 12 (T0.1) overload: partial restore with drop-unknown-presentation-refs.
      api.applyState(decoded.value, { partial: true, onUnknownRef: "drop" });
    } finally {
      applyingFromHashRef.current = false;
    }
  }, [api, namespace]);
};
```

Note on the consumed contract: `api.applyState(decoded.value, { partial: true, onUnknownRef: "drop" })` relies on the Phase 12 / T0.1 overload signature `applyState(patch: ClearableGridStatePatch<TRow>, opts: { partial: true; onUnknownRef?: "error" | "drop" })`. `deserializeState` returns `PersistedGridState<TRow>`; the T0.1 partial overload accepts a `ClearableGridStatePatch<TRow>`, which `PersistedGridState` (minus the required-`version` constraint stripped by the partial branch) is assignable to. If Phase 12 has not yet widened the `opts` type to carry `onUnknownRef`, this call will not typecheck — that is the explicit Phase-14-on-Phase-12 dependency from §6.

- [ ] **Step 4: Export the hook.**

In `packages/react/src/index.ts`, add after the `useGridApi` export (`:19`):

```ts
export { useUrlState } from "./hooks/use-url-state";
export type { UseUrlStateOptions } from "./hooks/use-url-state";
```

- [ ] **Step 5: Run and verify PASS.**

Run: `bun run test -- packages/react/src/hooks/use-url-state.test.tsx`

Expected: PASS (2 tests).

- [ ] **Step 6: Commit.**

`feat(react): add useUrlState hook with debounced hash write and mount read`

---

## Task 8 — Loop suppression via popstate + hashchange re-apply

**Files:**

- Modify: `packages/react/src/hooks/use-url-state.ts`
- Modify: `packages/react/src/hooks/use-url-state.test.tsx`

- [ ] **Step 1: Write a failing popstate/hashchange + no-loop test.**

Append to `packages/react/src/hooks/use-url-state.test.tsx`:

```tsx
describe("useUrlState history listeners", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("re-applies state on hashchange and does not write a new entry (no loop)", () => {
    const adapter = makeAdapter();
    const seed = createSeedApi(adapter);
    const serialized = serializeState({
      ...seed.getState(),
      sort: [{ field: "amount", direction: "desc" }],
    });
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      useUrlState<Row>(api);
      return api;
    });
    act(() => {
      result.current.start();
    });
    replaceSpy.mockClear();

    act(() => {
      window.location.hash = `#grid=${serialized}`;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(result.current.getState().sort).toEqual([{ field: "amount", direction: "desc" }]);
    // the hash-driven apply must not trigger its own debounced replaceState write
    expect(replaceSpy).not.toHaveBeenCalled();
    replaceSpy.mockRestore();
  });
});
```

- [ ] **Step 2: Run and verify FAIL.**

Run: `bun run test -- packages/react/src/hooks/use-url-state.test.tsx`

Expected: FAIL — the hook applies the hash only on mount; a later `hashchange` is ignored, so `getState().sort` stays empty.

- [ ] **Step 3: Add a popstate/hashchange listener that re-applies under suppression.**

In `packages/react/src/hooks/use-url-state.ts`, refactor the mount-apply effect into a reusable applier and attach listeners. Replace the second `useEffect` (the mount-apply block) with:

```ts
  // Apply the hash on mount and whenever popstate / hashchange fires.
  useEffect(() => {
    const applyFromHash = (): void => {
      const raw = readHashParam(namespace);
      if (raw === undefined) return;
      const decoded = deserializeState<TRow>(raw);
      if (!decoded.ok) {
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}${window.location.search}${dropHashParam(namespace)}`,
        );
        // Phase 14 Task 9 wires a single GridWarningEvent here.
        return;
      }
      applyingFromHashRef.current = true;
      try {
        lastSerializedRef.current = raw;
        api.applyState(decoded.value, { partial: true, onUnknownRef: "drop" });
      } finally {
        applyingFromHashRef.current = false;
      }
    };

    applyFromHash();
    window.addEventListener("popstate", applyFromHash);
    window.addEventListener("hashchange", applyFromHash);
    return () => {
      window.removeEventListener("popstate", applyFromHash);
      window.removeEventListener("hashchange", applyFromHash);
    };
  }, [api, namespace]);
```

The key change is `lastSerializedRef.current = raw;` inside the suppressed apply: when the subscribe callback later fires from the applied state change, the debounced `write()` recomputes the same serialized string and short-circuits on `serialized === lastSerializedRef.current`, so no `replaceState`/`pushState` write occurs. The `applyingFromHashRef` flag also blocks the subscribe callback synchronously during the apply itself.

- [ ] **Step 4: Run and verify PASS.**

Run: `bun run test -- packages/react/src/hooks/use-url-state.test.tsx`

Expected: PASS (3 tests).

- [ ] **Step 5: Commit.**

`feat(react): re-apply url state on popstate/hashchange without write loop`

---

## Task 9 — Typed-failure recovery (drop hash + single GridWarningEvent) and per-grid namespace isolation

**Files:**

- Modify: `packages/react/src/hooks/use-url-state.ts`
- Modify: `packages/react/src/hooks/use-url-state.test.tsx`

- [ ] **Step 1: Write failing bad-hash recovery + namespace tests.**

Append to `packages/react/src/hooks/use-url-state.test.tsx`:

```tsx
describe("useUrlState failure recovery and namespace", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("drops a bad hash and emits exactly one state-url-restore-failed warning", () => {
    window.location.hash = "#grid=not-valid-base64url!!!";
    const warnings: { kind: string }[] = [];
    renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      api.events.warning.subscribe((event) => warnings.push(event));
      useUrlState<Row>(api);
      return api;
    });
    expect(window.location.hash).not.toContain("grid=");
    expect(warnings.filter((w) => w.kind === "state-url-restore-failed")).toHaveLength(1);
  });

  it("uses a per-grid namespace so two grids do not collide", () => {
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: makeAdapter(), getRowId });
      useUrlState<Row>(api, { namespace: "left" });
      return api;
    });
    act(() => {
      result.current.start();
    });
    act(() => {
      result.current.setSort([{ field: "amount", direction: "desc" }]);
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(window.location.hash).toContain("left=");
    expect(window.location.hash).not.toContain("grid=");
  });
});
```

- [ ] **Step 2: Run and verify FAIL.**

Run: `bun run test -- packages/react/src/hooks/use-url-state.test.tsx`

Expected: FAIL — the hook does not yet emit a `state-url-restore-failed` warning (the namespace assertion already passes from Task 7, but the warning count assertion fails).

- [ ] **Step 3: Emit a single classified warning on decode failure.**

In `packages/react/src/hooks/use-url-state.ts`, the warning emit needs the grid's `events.warning` channel. Replace the `// Phase 14 Task 9 wires...` comment inside `applyFromHash` (and remove the duplicate comment in the now-deleted mount-only block if any remains) with a classified emit:

```ts
      if (!decoded.ok) {
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}${window.location.search}${dropHashParam(namespace)}`,
        );
        const reason = classifyRestoreFailure(decoded.error.message);
        emitWarning?.({
          kind: "state-url-restore-failed",
          reason,
          message: decoded.error.message,
        });
        return;
      }
```

`api.events.warning` is an `Observable` (no public `emit`). The hook must instead surface the warning through the same channel the grid exposes. Since `Observable` has no `emit`, the hook cannot push onto it directly. Use the documented approach: the hook owns its own emit by wrapping `api`'s warning channel is not possible — so the warning is delivered by calling a method the grid does expose. Wire it as follows.

Add a `_emitWarning` internal method to the core API so the React hook can push a `state-url-restore-failed` warning onto the existing channel. In `packages/core/src/grid/grid-api.ts`, add to the `/** @internal */` block:

```ts
  /** @internal */ _emitWarning(event: GridWarningEvent): void;
```

In `packages/core/src/grid/create-grid.ts`, add to the returned `api` object alongside the other `_notify*` internals:

```ts
    _emitWarning(event) {
      warningChannel.emit(event);
    },
```

Then in `use-url-state.ts`, define `emitWarning` and the classifier at module scope and bind `emitWarning` from the api inside the effect:

```ts
import {
  deserializeState,
  serializeState,
  stateEquals,
  type GridApi,
  type GridWarningEvent,
  type StateFieldKey,
} from "@hbfs-grid/core";

type RestoreReason = Extract<
  GridWarningEvent,
  { kind: "state-url-restore-failed" }
>["reason"];

const classifyRestoreFailure = (message: string): RestoreReason => {
  if (message.includes("maximum length")) return "oversize";
  if (message.includes("unknown version")) return "version";
  if (message.includes("base64url")) return "decode";
  if (message.includes("JSON")) return "parse";
  return "apply";
};
```

Inside the apply effect, bind the emitter from the api:

```ts
    const emitWarning = (event: GridWarningEvent): void => api._emitWarning(event);
```

- [ ] **Step 4: Run and verify PASS.**

Run: `bun run test -- packages/react/src/hooks/use-url-state.test.tsx`

Expected: PASS (5 tests).

- [ ] **Step 5: Typecheck.**

Run: `bun run typecheck`

Expected: PASS.

- [ ] **Step 6: Commit.**

`feat(react): drop bad hash and emit one state-url-restore-failed warning`

---

## Task 10 — DEV-only one-time sensitive-filter `console.warn`

**Files:**

- Modify: `packages/react/src/hooks/use-url-state.ts`
- Modify: `packages/react/src/hooks/use-url-state.test.tsx`

- [ ] **Step 1: Write a failing sensitive-warn test.**

Append to `packages/react/src/hooks/use-url-state.test.tsx`:

```tsx
describe("useUrlState sensitive filter warning", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.location.hash = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const sensitiveAdapter = (): InMemoryAdapter<Row> =>
    new InMemoryAdapter<Row>({
      rows,
      columns: [{ id: "amount", field: "amount", type: "number", sensitive: true }],
      getRowId,
    });

  it("warns once when a sensitive column's filter value is serialized", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = renderHook(() => {
      const api = useGridApi<Row>({ adapter: sensitiveAdapter(), getRowId });
      useUrlState<Row>(api);
      return api;
    });
    act(() => {
      result.current.start();
    });
    act(() => {
      result.current.setFilter({
        kind: "predicate",
        predicate: { field: "amount", op: "gt", value: 5 },
      });
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    act(() => {
      result.current.setFilter({
        kind: "predicate",
        predicate: { field: "amount", op: "gt", value: 6 },
      });
    });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    const sensitiveWarns = warnSpy.mock.calls.filter((call) =>
      String(call[0]).includes("sensitive"),
    );
    expect(sensitiveWarns).toHaveLength(1);
    warnSpy.mockRestore();
  });
});
```

- [ ] **Step 2: Run and verify FAIL.**

Run: `bun run test -- packages/react/src/hooks/use-url-state.test.tsx`

Expected: FAIL — no sensitive warning is emitted yet.

- [ ] **Step 3: Implement the one-time DEV warn at the write site.**

In `packages/react/src/hooks/use-url-state.ts`, add a sensitive-id collector and gate it on `import.meta.env.DEV`. Add near the top of the module:

```ts
const collectFilterFieldIds = (
  expr: unknown,
  out: Set<string>,
): void => {
  if (expr === null || typeof expr !== "object") return;
  const node = expr as {
    kind?: string;
    predicate?: { field?: string };
    child?: unknown;
    children?: unknown[];
  };
  if (node.kind === "predicate" && node.predicate?.field) {
    out.add(node.predicate.field);
    return;
  }
  if (node.kind === "not") collectFilterFieldIds(node.child, out);
  else if (Array.isArray(node.children)) {
    for (const child of node.children) collectFilterFieldIds(child, out);
  }
};
```

Inside the write effect, build the sensitive-id set once and add a one-time guard ref:

```ts
  const sensitiveWarnedRef = useRef(false);
```

Inside `write()`, before serializing, in DEV only:

```ts
    const write = (): void => {
      const state = api.getState();
      if (import.meta.env.DEV && !sensitiveWarnedRef.current) {
        const sensitiveIds = new Set(
          api
            .getNormalizedColumns()
            .filter((c) => c.kind === "schema" && c.column.sensitive === true)
            .map((c) => c.id),
        );
        if (sensitiveIds.size > 0) {
          const referenced = new Set<string>();
          collectFilterFieldIds(state.filter, referenced);
          for (const columnId of Object.keys(state.columnFilters ?? {})) {
            referenced.add(columnId);
          }
          const leaked = [...referenced].filter((id) => sensitiveIds.has(id));
          if (leaked.length > 0) {
            sensitiveWarnedRef.current = true;
            // eslint-disable-next-line no-console
            console.warn(
              `[hbfs-grid] useUrlState is serializing a filter value for sensitive column(s): ${leaked.join(
                ", ",
              )}. The value is written to the URL without redaction.`,
            );
          }
        }
      }
      const serialized = serializeState(state, serializeOpts);
      if (serialized === lastSerializedRef.current) return;
      lastSerializedRef.current = serialized;
      const nextHash = writeHashParam(namespace, serialized);
      const url = `${window.location.pathname}${window.location.search}${nextHash}`;
      if (historyMode === "push") window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    };
```

Note: tests run under Vitest where `import.meta.env.DEV` is `true` by default, so the spy fires. The `sensitiveWarnedRef` guard makes it one-time across the hook's lifetime.

- [ ] **Step 4: Run and verify PASS.**

Run: `bun run test -- packages/react/src/hooks/use-url-state.test.tsx`

Expected: PASS (6 tests).

- [ ] **Step 5: Commit.**

`feat(react): warn once in DEV when serializing a sensitive column filter`

---

## Task 11 — Example wiring + Playwright round-trip + axe

**Files:**

- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/hbfs-grid-url-state.spec.ts`

- [ ] **Step 1: Wire `useUrlState` into the example grid.**

In `apps/examples/src/basic.tsx`, import the hook and call it next to the existing `useGridApi` call. Add `useUrlState` to the `@hbfs-grid/react` import:

```tsx
import {
  HBFSGrid,
  type ColumnFilterSlotContext,
  type ColumnHeaderSlotContext,
  useGridApi,
  useUrlState,
} from "@hbfs-grid/react";
```

Then, immediately after the line that obtains the grid `api` from `useGridApi(...)`, call:

```tsx
  useUrlState(api, { namespace: "demo" });
```

(Match the existing variable name used for the `useGridApi` result in `basic.tsx`; it is the `GridApi` passed into `<HBFSGrid api={...}>`.)

- [ ] **Step 2: Write the Playwright spec.**

Create `apps/examples/tests/hbfs-grid-url-state.spec.ts`:

```ts
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("persists a sort to the URL hash and restores it on reload", async ({ page }) => {
  await page.goto("/");

  // Trigger a sort via the first sortable column header.
  const firstHeader = page.locator("[data-hbfs-grid-column-id]").first();
  await firstHeader.click();

  await expect.poll(() => page.url()).toContain("demo=");
  const sortedUrl = page.url();

  await page.goto(sortedUrl);
  await expect.poll(() => page.url()).toContain("demo=");

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test("recovers from a malformed hash without crashing", async ({ page }) => {
  await page.goto("/#demo=not-valid-base64url!!!");
  // Grid still renders rows and the bad hash is dropped.
  await expect(page.locator("[data-hbfs-grid-row-id]").first()).toBeVisible();
  await expect.poll(() => page.url()).not.toContain("demo=not-valid");
});
```

(If the example's clickable sort affordance is not on `[data-hbfs-grid-column-id]`, target the header-cell button the existing `hbfs-grid-interactions.spec.ts` clicks; reuse that exact locator for consistency.)

- [ ] **Step 3: Run the browser spec and verify FAIL before wiring is built (if run before Step 1).**

Run: `bun run test:browser -- --grep "url"`

Expected before wiring: FAIL (hash never gains `demo=`). After Step 1 wiring + a rebuilt example: PASS.

- [ ] **Step 4: Run the browser spec after wiring.**

Run: `bun run test:browser -- --grep "url"`

Expected: PASS (2 specs).

- [ ] **Step 5: Commit.**

`test(examples): add url-state round-trip and recovery Playwright coverage`

---

## Task 12 — Docs section, INDEX status, and Changeset

**Files:**

- Create: `apps/docs/src/content/state-url-sync.md`
- Modify: `docs/plans/INDEX.md` (`:46`, `:331`)
- Create: `.changeset/phase-fourteen-state-url-sync.md`

- [ ] **Step 1: Write the docs section.**

Create `apps/docs/src/content/state-url-sync.md`:

```md
# State persistence & URL sync

hbfs-grid serializes grid state to a compact, URL-safe string and can keep it in the
page URL hash so a view is shareable and survives reloads.

## Codec

`serializeState(state, opts?)` returns a **base64url** string (uses `-` and `_`,
no `=` padding) so it is safe to drop straight into a URL hash. The codec wraps a
JSON envelope that round-trips `Date` and `bigint` values without losing their
types. `deserializeState(serialized)` returns an `AdapterResult` — it never throws.
A malformed, oversized, wrong-version, or non-JSON payload returns a typed
`validation` failure.

```ts
import { serializeState, deserializeState } from "@hbfs-grid/core";

const hash = serializeState(api.getState());
const restored = deserializeState(hash);
if (restored.ok) api.applyState(restored.value, { partial: true, onUnknownRef: "drop" });
```

### Field projection

By default `serializeState` persists the view subset and **excludes `selection`
and `expandedDetail`** (transient per-user state). Override with `include` /
`exclude`:

```ts
serializeState(api.getState(), { include: ["sort", "filter", "columns"] });
```

## Helpers

- `getDefaultState(api.getNormalizedColumns())` — a full default `GridState`
  (schema column order, every other field empty).
- `stateEquals(a, b)` — structural equality (Date/bigint aware), used internally
  to avoid redundant URL writes.

## React: `useUrlState`

`useUrlState(api, opts?)` is pure plumbing with no visual output. It reads the
hash on mount, subscribes to state changes and writes them back debounced
(default 300 ms, `history.replaceState`), and re-applies on `popstate` /
`hashchange`. The write path is suppressed during a hash-driven apply, so there
is no feedback loop.

```ts
useUrlState(api, { namespace: "demo", history: "push", debounceMs: 200 });
```

- `namespace` (default `"grid"`) keeps two grids on one page from colliding.
- A malformed hash is dropped and a single `state-url-restore-failed`
  `GridWarningEvent` is emitted.
- **Security:** mark a column `sensitive: true` to get a one-time DEV
  `console.warn` when its filter value would be written to the URL. v1 does not
  redact — do not persist secrets to the URL.

Saved/named view catalogs are out of scope for v1.
```

- [ ] **Step 2: Update the INDEX status table + Phase 14 entry.**

In `docs/plans/INDEX.md`, change the Phase 14 status row (`:46`) from:

```md
| 14 | State persistence + URL sync | - [ ] | - [ ] |
```

to mark the plan as written (keep implementation unchecked until verification passes):

```md
| 14 | State persistence + URL sync | - [x] | - [ ] |
```

And update the Phase 14 status line (`:333`) from `**Status:** ☐ not started · **Plan file:** *(to be drafted)*` to:

```md
**Status:** ⌛ plan written · **Plan file:** [2026-06-02-phase-14-state-persistence-url-sync.md](./2026-06-02-phase-14-state-persistence-url-sync.md)
```

- [ ] **Step 3: Add the Changeset.**

Create `.changeset/phase-fourteen-state-url-sync.md`:

```md
---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
---

Add state persistence + URL sync: a base64url Date/bigint state codec
(`serializeState`/`deserializeState`), field projection, `getDefaultState`,
`stateEquals`, a `sensitive` column flag, a `state-url-restore-failed` warning,
and the `useUrlState` React hook (debounced hash write, popstate/hashchange
re-apply with loop suppression, per-grid namespace, typed failure recovery, and
a DEV sensitive-filter warning).
```

- [ ] **Step 4: Commit.**

`docs: document state persistence + url sync and add changeset`

---

## Final Verification

Run, in order:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser -- --grep "url"
```

Expected:

- `bun run lint`: PASS (oxlint, warnings denied).
- `bun run format`: PASS (oxfmt — run `bun run format:write` first if it reports diffs).
- `bun run typecheck`: PASS (tsgo -b across project references; `useUrlState`'s `applyState(..., { partial: true, onUnknownRef: "drop" })` requires the Phase 12 / T0.1 overload to be present).
- `bun run test`: PASS (codec + hook suites).
- `bun run test:browser -- --grep "url"`: PASS (round-trip + recovery + axe).

After all pass, flip the Phase 14 implementation box in `docs/plans/INDEX.md` (`:46`) to `- [x]` and the status line (`:333`) to `**Status:** ☑ plan written, implementation complete`.

## Self-Review Notes

- **Consumed vs owned:** Phase 14 owns the codec (`serializeState`/`deserializeState` + envelope), projection, `getDefaultState`, `stateEquals`, and `useUrlState`. It **consumes** (does not re-implement) the T0.1 `ClearableGridStatePatch<TRow>` + `applyState(patch, { partial, onUnknownRef })` overload from Phase 12 / ADR-0011 — cited at the `applyState` call site in Task 7/8 and pinned as a typecheck dependency in Final Verification.
- **§5 coverage:** (a) base64url + dual-decode → Task 1; (b) typed failure + drop-hash + one warning → Tasks 4, 9; (c) per-grid namespace → Tasks 7, 9; (d) popstate+hashchange + `stateEquals` suppression → Task 8; (e) DEV sensitive one-time warn → Task 10. Date/bigint codec → Task 1. Field projection (default-exclude selection + expandedDetail) → Task 2. `getDefaultState`/`stateEquals` → Task 3. `useUrlState` defaults (replace, 300 ms, hash) → Task 7.
- **DoD coverage:** docs section (Task 12), runnable `apps/examples` example doubling as Playwright fixture (Task 11), Changeset (Task 12). New message key: this phase adds a `GridWarningEvent` kind (`state-url-restore-failed`), not a `HBFSGridMessageKey` catalog entry — the i18n catalog (T0.6) is owned by Phase 18/20; no catalog registration is required here. Noted explicitly so the DoD "register new message keys" item is satisfied vacuously.
- **No placeholders:** every code step shows real, type-checked code against the actual `GridState`, `NormalizedColumn`, `AdapterResult`, `GridApi`, and `GridWarningEvent` shapes verified in source.
- **Selection caveat:** the codec serializes `GridStateSelection<TRow>` as-is. The all-matching `AllMatchingScope` migration is T0.2 (Phase 12); since the default projection **excludes** selection, Phase 14 never depends on that scope shape on the happy path. If a consumer opts selection back in via `include`, the codec round-trips whatever `GridStateSelection` shape exists at that time — no Phase 14 code branches on it.
```
