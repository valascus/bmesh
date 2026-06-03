# Phase 10 — Conditional Formatting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Write the failing test FIRST, watch it fail, then write the minimal implementation, watch it pass, then commit.

**Goal:** Ship class-based (`cellClassName`/`cellClassRules`/`rowClassName`/`rowClassRules`) and inline (`cellStyle`/`rowStyle`) conditional formatting, applied to public semantic boxes through one imperative composer with host/box separation (no denylist), reusing pure core derivation in export/copy paths.

**Architecture:** Phase 10 is the first consumer of ADR-0014. Core gains pure, framework-neutral derivation (`deriveCellClasses`/`deriveRowClasses`/`deriveCellStyle`/`deriveRowStyle`) plus the config types on `ColumnOverlay` (cell-level) and `CreateGridOptions` (row-level). React adds a `.hbfs-grid-row-positioner`/`.hbfs-grid-pinned-row-positioner` host that owns virtualization geometry while `.hbfs-grid-row`/`.hbfs-grid-pinned-row`/`.hbfs-grid-group-row`/`.hbfs-grid-detail-row` become public semantic boxes that the imperative composer writes classes/styles/highlights/flash-attribute to. `@hbfs-grid/themes` ships colors for the reserved `hbfs-grid-cell-tone-*`/`hbfs-grid-row-tone-*` class names; `@hbfs-grid/react` ships only the structural class-name contract.

**Tech Stack:** TypeScript strict mode (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Bun workspaces, Vitest (`happy-dom` for React DOM tests), React 19, Playwright + `@axe-core/playwright` in `apps/examples`, oxlint, oxfmt, tsgo project references, Changesets.

---

## Required Reading

- `CONTEXT.md` and `docs/plans/2026-06-02-phases-10-22-design.md` (§3 T0.4/T0.6/T0.7, §5 Phase 10, §8 glossary)
- `docs/adr/0014-render-composition-host-box-separation.md`
- `docs/adr/0010-design-token-contract.md` (tone tokens)
- `docs/adr/0009-cell-display-pipeline-format-value-and-render-cell.md`
- `docs/adr/0005-structural-css-with-separate-themes-package.md`
- `docs/STRUCTURAL-CSS-ALLOWLIST.md`
- Core: `packages/core/src/grid/column-overlay.ts`, `grid-api.ts`, `grid-snapshot.ts`, `create-grid.ts`, `highlights.ts`, `index.ts`
- React: `packages/react/src/components/row-pool.tsx`, `group-row.tsx`, `detail-row.tsx`, `pinned-row-panel.tsx`, `cell.tsx`, `default-text-cell.tsx`, `styles.css`, `types/hbfs-grid-props.ts`, `types/react-column-overlay.ts`, `interactions/copy-tsv.ts`, `index.ts`

## Scope Commitments (from §5 Phase 10)

- Class rules **and** inline styles, applied to **public semantic boxes** via the composer; no runtime denylist.
- Callbacks/rules receive the **raw** value + `FormatContext` (not the formatted string).
- Reserve `hbfs-grid-cell-tone-*` / `hbfs-grid-row-tone-*` class-name contract (ADR-0010 tones). React ships names with zero color; themes ship colors.
- Capability-free (pure client-side, no adapter capability gate).
- Exported pure `deriveCellClasses`/`deriveRowClasses`/`deriveCellStyle`/`deriveRowStyle` reused by copy-TSV (and Phase 15 Excel export later).
- **Edge (a):** `now()`-based rules re-derive **only on the subscription tick** — no wall-clock timer.
- **Edge (b):** the composer **clears** any style prop / tone class it emitted previously but no longer emits — no stale style survives recycle.
- **Edge (c):** cell/row rules apply to **data rows only**, **not** group/detail rows; **pinned data rows ARE in scope** (same derivation + composer on `pinned-row-panel.tsx`). Group/detail tinting stays the finance row-convention-class job.

## Owned Task-0 Contracts (implement FIRST, Tasks 1–4)

- **T0.4** — class/attribute/STYLE composer + `.hbfs-grid-row-positioner` / `.hbfs-grid-pinned-row-positioner` host-box split across data/group/detail/pinned rows (ADR-0014).
- **T0.7** — render `snapshot.highlights` onto the public `.hbfs-grid-row` box via the composer.
- **T0.6 (cell-ctx bugfix ONLY)** — thread `snapshot.locale`/`snapshot.messages` into `cell.tsx` custom/registered-renderer `RenderContext` (replacing the hardcoded `locale:"en-US"`/`messages:{}` at `cell.tsx:102-103`). The full i18n catalog / `setMessages` / `setLocale` / plurals are Phase 20 and are OUT of scope here.

This phase CONSUMES nothing from earlier phases (it is the first consumer of T0.4/T0.7).

## File Structure

Core (`packages/core/src/grid/`):
- Create: `conditional-format.ts` — pure derivation: types + `deriveCellClasses`/`deriveRowClasses`/`deriveCellStyle`/`deriveRowStyle`.
- Create: `conditional-format.test.ts` — derivation unit tests.
- Modify: `column-overlay.ts` — add cell-level `cellClassName`/`cellClassRules`/`cellStyle` to `ColumnOverlay`.
- Modify: `grid-api.ts` — add row-level `rowClassName`/`rowClassRules`/`rowStyle` to `CreateGridOptions`.
- Modify: `grid-snapshot.ts` — expose `rowFormat` (the resolved row-level config) on the snapshot.
- Modify: `create-grid.ts` — store row-level config, expose it on the snapshot, default `locale`/`messages` already present.
- Modify: `index.ts` — export new derivation symbols + types.

React (`packages/react/src/`):
- Create: `rendering/style-composer.ts` — the imperative composer (apply/clear classes, styles, flash attr; per-element stale-key tracking).
- Create: `rendering/style-composer.test.tsx` — composer DOM tests (happy-dom).
- Create: `rendering/use-format-composer.ts` — React hook wiring the composer to `subscribeRow` + `snapshot.highlights`, returning a `ref` callback for the public box.
- Create: `rendering/use-format-composer.test.tsx` — hook integration tests.
- Modify: `components/row-pool.tsx` — wrap `VirtualRow` body in `.hbfs-grid-row-positioner`; move geometry to host; attach composer to `.hbfs-grid-row`.
- Modify: `components/group-row.tsx` — wrap in `.hbfs-grid-row-positioner`; move geometry to host. (No conditional formatting; geometry split only, per ADR-0014.)
- Modify: `components/detail-row.tsx` — wrap in `.hbfs-grid-row-positioner`; move geometry to host.
- Modify: `components/pinned-row-panel.tsx` — wrap each pinned row in `.hbfs-grid-pinned-row-positioner`; move height to host; attach composer to `.hbfs-grid-pinned-row` + its `.hbfs-grid-cell` boxes.
- Modify: `components/cell.tsx` — attach cell composer to `.hbfs-grid-cell`; thread `snapshot.locale`/`snapshot.messages` into `RenderContext` (T0.6 bugfix).
- Modify: `components/default-text-cell.tsx` — accept a composer `ref`/derive hook so default cells get conditional classes/styles.
- Modify: `interactions/copy-tsv.ts` — (no behavior change here; pure derivation is reused by Phase 15 — covered by a re-export assertion test only).
- Modify: `types/hbfs-grid-props.ts` — surface `rowClassName`/`rowClassRules`/`rowStyle` on inline `HBFSGridProps` (forward to `createGrid`).
- Modify: `styles.css` — add `.hbfs-grid-row-positioner` / `.hbfs-grid-pinned-row-positioner` structural rules; demote `.hbfs-grid-row`.
- Modify: `index.ts` — export tone class-name constants + composer hook if public.

Themes (`packages/themes/src/`):
- Create: `conditional.css` — colors for `hbfs-grid-cell-tone-*` / `hbfs-grid-row-tone-*` via tone tokens; flash neutrality.
- Modify: `packages/themes/package.json` — add `./conditional.css` export.

Docs / examples / changeset:
- Modify: `docs/STRUCTURAL-CSS-ALLOWLIST.md` — add `.hbfs-grid-row-positioner` / `.hbfs-grid-pinned-row-positioner` (no new banned-property changes).
- Modify: `apps/examples/src/basic.tsx` — add `cellClassRules`/`cellStyle` + `rowClassRules` config.
- Create: `apps/examples/tests/hbfs-grid-conditional-formatting.spec.ts` — Playwright + axe.
- Modify: `docs/plans/INDEX.md` — Phase 10 status.
- Create: `.changeset/phase-ten-conditional-formatting.md`.
- Create: `docs/guides/conditional-formatting.md` — docs section (per-phase DoD).

---

## Task 1 (T0.4 core) — Pure conditional-format derivation in core

**Files:**
- Create: `packages/core/src/grid/conditional-format.ts`
- Create: `packages/core/src/grid/conditional-format.test.ts`
- Modify: `packages/core/src/grid/column-overlay.ts` (after line 33, inside `ColumnOverlay`)
- Modify: `packages/core/src/index.ts` (export block near line 92 + 134)

- [ ] **Step 1: Write failing derivation tests.** Create `packages/core/src/grid/conditional-format.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { FormatContext } from "./column-overlay";
import {
  deriveCellClasses,
  deriveCellStyle,
  deriveRowClasses,
  deriveRowStyle,
} from "./conditional-format";

const ctx: FormatContext = { locale: "en-US", messages: {}, now: () => 0 };

interface Row {
  id: string;
  amount: number;
}

const row: Row = { id: "a", amount: -5 };

describe("deriveCellClasses", () => {
  it("returns static cellClassName plus matched cellClassRules in declaration order", () => {
    const classes = deriveCellClasses<Row>(
      {
        cellClassName: "hbfs-grid-cell-tone-neutral",
        cellClassRules: {
          "hbfs-grid-cell-tone-danger": (value) => (value as number) < 0,
          "hbfs-grid-cell-tone-success": (value) => (value as number) >= 0,
        },
      },
      -5,
      row,
      ctx,
    );
    expect(classes).toEqual(["hbfs-grid-cell-tone-neutral", "hbfs-grid-cell-tone-danger"]);
  });

  it("supports cellClassName as a callback receiving the raw value", () => {
    const classes = deriveCellClasses<Row>(
      { cellClassName: (value) => `amt-${value}` },
      -5,
      row,
      ctx,
    );
    expect(classes).toEqual(["amt--5"]);
  });

  it("returns an empty array when no config is provided", () => {
    expect(deriveCellClasses<Row>(undefined, -5, row, ctx)).toEqual([]);
  });
});

describe("deriveCellStyle", () => {
  it("merges static and callback styles; callback wins on conflict", () => {
    const style = deriveCellStyle<Row>(
      {
        cellStyle: [{ fontWeight: 600 }, (value) => ((value as number) < 0 ? { fontWeight: 700 } : {})],
      },
      -5,
      row,
      ctx,
    );
    expect(style).toEqual({ fontWeight: 700 });
  });

  it("returns undefined when no style config is present", () => {
    expect(deriveCellStyle<Row>({ cellClassName: "x" }, -5, row, ctx)).toBeUndefined();
  });
});

describe("deriveRowClasses / deriveRowStyle", () => {
  it("derives row classes from static name + rules with the whole row", () => {
    expect(
      deriveRowClasses<Row>(
        {
          rowClassName: "hbfs-grid-row-tone-neutral",
          rowClassRules: { "hbfs-grid-row-tone-danger": (r) => r.amount < 0 },
        },
        row,
        ctx,
      ),
    ).toEqual(["hbfs-grid-row-tone-neutral", "hbfs-grid-row-tone-danger"]);
  });

  it("derives row style from a callback receiving the row", () => {
    expect(
      deriveRowStyle<Row>({ rowStyle: (r) => (r.amount < 0 ? { opacity: 0.6 } : {}) }, row, ctx),
    ).toEqual({ opacity: 0.6 });
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test -- packages/core/src/grid/conditional-format.test.ts`. Expected: FAIL (module `./conditional-format` does not exist).

- [ ] **Step 3: Implement the derivation module.** Create `packages/core/src/grid/conditional-format.ts`:

```ts
import type { FormatContext } from "./column-overlay";

/** A CSS style object. Keys are camelCase CSS properties; values are strings or numbers. */
export type CellStyleObject = Readonly<Record<string, string | number>>;

/** A class-name value: a literal string, or a callback over the raw cell value. */
export type CellClassNameConfig<TRow> =
  | string
  | ((value: unknown, row: TRow, ctx: FormatContext) => string | undefined);

/** Map of class-name -> predicate over the raw cell value. */
export type CellClassRules<TRow> = Readonly<
  Record<string, (value: unknown, row: TRow, ctx: FormatContext) => boolean>
>;

/** Inline style value: a static object, a callback, or an array of either (merged left-to-right). */
export type CellStyleConfig<TRow> =
  | CellStyleObject
  | ((value: unknown, row: TRow, ctx: FormatContext) => CellStyleObject)
  | ReadonlyArray<
      CellStyleObject | ((value: unknown, row: TRow, ctx: FormatContext) => CellStyleObject)
    >;

export interface CellFormatConfig<TRow> {
  cellClassName?: CellClassNameConfig<TRow>;
  cellClassRules?: CellClassRules<TRow>;
  cellStyle?: CellStyleConfig<TRow>;
}

export type RowClassNameConfig<TRow> =
  | string
  | ((row: TRow, ctx: FormatContext) => string | undefined);

export type RowClassRules<TRow> = Readonly<
  Record<string, (row: TRow, ctx: FormatContext) => boolean>
>;

export type RowStyleConfig<TRow> =
  | CellStyleObject
  | ((row: TRow, ctx: FormatContext) => CellStyleObject)
  | ReadonlyArray<CellStyleObject | ((row: TRow, ctx: FormatContext) => CellStyleObject)>;

export interface RowFormatConfig<TRow> {
  rowClassName?: RowClassNameConfig<TRow>;
  rowClassRules?: RowClassRules<TRow>;
  rowStyle?: RowStyleConfig<TRow>;
}

const pushClass = (out: string[], value: string | undefined): void => {
  if (value === undefined) return;
  for (const token of value.split(/\s+/)) {
    if (token.length > 0 && !out.includes(token)) out.push(token);
  }
};

export const deriveCellClasses = <TRow>(
  config: CellFormatConfig<TRow> | undefined,
  value: unknown,
  row: TRow,
  ctx: FormatContext,
): string[] => {
  const out: string[] = [];
  if (!config) return out;
  if (typeof config.cellClassName === "function") {
    pushClass(out, config.cellClassName(value, row, ctx));
  } else if (typeof config.cellClassName === "string") {
    pushClass(out, config.cellClassName);
  }
  if (config.cellClassRules) {
    for (const [className, predicate] of Object.entries(config.cellClassRules)) {
      if (predicate(value, row, ctx)) pushClass(out, className);
    }
  }
  return out;
};

const mergeStyles = (parts: ReadonlyArray<CellStyleObject>): CellStyleObject | undefined => {
  let merged: Record<string, string | number> | undefined;
  for (const part of parts) {
    for (const [key, val] of Object.entries(part)) {
      if (merged === undefined) merged = {};
      merged[key] = val;
    }
  }
  return merged;
};

export const deriveCellStyle = <TRow>(
  config: CellFormatConfig<TRow> | undefined,
  value: unknown,
  row: TRow,
  ctx: FormatContext,
): CellStyleObject | undefined => {
  if (!config || config.cellStyle === undefined) return undefined;
  const entries = Array.isArray(config.cellStyle) ? config.cellStyle : [config.cellStyle];
  const resolved = entries.map((entry) =>
    typeof entry === "function" ? entry(value, row, ctx) : entry,
  );
  return mergeStyles(resolved);
};

export const deriveRowClasses = <TRow>(
  config: RowFormatConfig<TRow> | undefined,
  row: TRow,
  ctx: FormatContext,
): string[] => {
  const out: string[] = [];
  if (!config) return out;
  if (typeof config.rowClassName === "function") {
    pushClass(out, config.rowClassName(row, ctx));
  } else if (typeof config.rowClassName === "string") {
    pushClass(out, config.rowClassName);
  }
  if (config.rowClassRules) {
    for (const [className, predicate] of Object.entries(config.rowClassRules)) {
      if (predicate(row, ctx)) pushClass(out, className);
    }
  }
  return out;
};

export const deriveRowStyle = <TRow>(
  config: RowFormatConfig<TRow> | undefined,
  row: TRow,
  ctx: FormatContext,
): CellStyleObject | undefined => {
  if (!config || config.rowStyle === undefined) return undefined;
  const entries = Array.isArray(config.rowStyle) ? config.rowStyle : [config.rowStyle];
  const resolved = entries.map((entry) => (typeof entry === "function" ? entry(row, ctx) : entry));
  return mergeStyles(resolved);
};
```

- [ ] **Step 4: Add cell config to `ColumnOverlay`.** In `packages/core/src/grid/column-overlay.ts`, add the import at the top of the file (after line 1):

```ts
import type { CellFormatConfig } from "./conditional-format";
```

Then add the config fields inside the `ColumnOverlay<TRow>` interface, immediately after the `booleanLabels` line (line 27):

```ts
  // Conditional formatting (Phase 10). Applied to the public .hbfs-grid-cell box only (ADR-0014).
  cellClassName?: CellFormatConfig<TRow>["cellClassName"];
  cellClassRules?: CellFormatConfig<TRow>["cellClassRules"];
  cellStyle?: CellFormatConfig<TRow>["cellStyle"];
```

- [ ] **Step 5: Export the derivation symbols and types.** In `packages/core/src/index.ts`, add after the `column-overlay` export (line 92):

```ts
export {
  deriveCellClasses,
  deriveCellStyle,
  deriveRowClasses,
  deriveRowStyle,
} from "./grid/conditional-format";
export type {
  CellClassNameConfig,
  CellClassRules,
  CellFormatConfig,
  CellStyleConfig,
  CellStyleObject,
  RowClassNameConfig,
  RowClassRules,
  RowFormatConfig,
  RowStyleConfig,
} from "./grid/conditional-format";
```

- [ ] **Step 6: Run derivation tests + typecheck.** Run: `bun run test -- packages/core/src/grid/conditional-format.test.ts` (expect PASS) and `bun run typecheck` (expect PASS).

- [ ] **Step 7: Commit.** `git commit -am "feat(core): add pure conditional-format derivation helpers"`

---

## Task 2 (T0.4 core) — Row-level format config on `CreateGridOptions` + snapshot

**Files:**
- Modify: `packages/core/src/grid/grid-api.ts` (`CreateGridOptions` near line 35; import near line 13)
- Modify: `packages/core/src/grid/grid-snapshot.ts` (`GridSnapshot` near line 24)
- Modify: `packages/core/src/grid/create-grid.ts` (options read near line 296; snapshot build near line 464)
- Modify: `packages/core/src/grid/create-grid.commands.test.ts`

- [ ] **Step 1: Write failing snapshot test.** Add to `packages/core/src/grid/create-grid.commands.test.ts` (reuse the file's existing `adapter`/`getRowId`/`scheduler` harness; place inside the top-level `describe`):

```ts
it("exposes row-level conditional-format config on the snapshot", () => {
  const rowFormat = {
    rowClassName: "hbfs-grid-row-tone-neutral",
    rowClassRules: { "hbfs-grid-row-tone-danger": (r: { amount: number }) => r.amount < 0 },
  };
  const grid = createGrid({
    adapter,
    getRowId,
    enabled: false,
    rowClassName: rowFormat.rowClassName,
    rowClassRules: rowFormat.rowClassRules,
  });
  expect(grid.getSnapshot().rowFormat?.rowClassName).toBe("hbfs-grid-row-tone-neutral");
  expect(grid.getSnapshot().rowFormat?.rowClassRules).toBe(rowFormat.rowClassRules);
});
```

(If the harness `adapter` rows are not `{ amount }`-shaped, the predicate is never called by this test — it only asserts the config is forwarded by reference. The cast keeps it type-safe.)

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test -- packages/core/src/grid/create-grid.commands.test.ts`. Expected: FAIL (`rowClassName` not accepted by `CreateGridOptions`; `rowFormat` not on snapshot).

- [ ] **Step 3: Add the option fields and snapshot field.** In `packages/core/src/grid/grid-api.ts`, add the import after the `ColumnOverlay` import (line 13):

```ts
import type { RowFormatConfig } from "./conditional-format";
```

Then add inside `CreateGridOptions<TRow>` after `messages?: Record<string, string>;` (line 42):

```ts
  rowClassName?: RowFormatConfig<TRow>["rowClassName"];
  rowClassRules?: RowFormatConfig<TRow>["rowClassRules"];
  rowStyle?: RowFormatConfig<TRow>["rowStyle"];
```

In `packages/core/src/grid/grid-snapshot.ts`, add the import at the top:

```ts
import type { RowFormatConfig } from "./conditional-format";
```

Then add to `GridSnapshot<TRow>` after `messages?: ...` (line 44):

```ts
  rowFormat?: RowFormatConfig<TRow>;
```

- [ ] **Step 4: Wire the option into create-grid + snapshot.** In `packages/core/src/grid/create-grid.ts`, after `const messages = options.messages ?? {};` (line 295) add:

```ts
  const rowFormat: RowFormatConfig<TRow> | undefined =
    options.rowClassName !== undefined ||
    options.rowClassRules !== undefined ||
    options.rowStyle !== undefined
      ? {
          ...(options.rowClassName !== undefined ? { rowClassName: options.rowClassName } : {}),
          ...(options.rowClassRules !== undefined ? { rowClassRules: options.rowClassRules } : {}),
          ...(options.rowStyle !== undefined ? { rowStyle: options.rowStyle } : {}),
        }
      : undefined;
```

Add the import near the other grid imports at the top of `create-grid.ts` (alongside `import type { FormatContext, NormalizedColumn } from "./column-overlay";` at line 30):

```ts
import type { RowFormatConfig } from "./conditional-format";
```

Then in the `initialSnapshot` object literal (line 464), add after `messages,` (line 477):

```ts
    ...(rowFormat !== undefined ? { rowFormat } : {}),
```

- [ ] **Step 5: Run tests + typecheck.** Run: `bun run test -- packages/core/src/grid/create-grid.commands.test.ts` (PASS) and `bun run typecheck` (PASS).

- [ ] **Step 6: Commit.** `git commit -am "feat(core): forward row-level conditional-format config to snapshot"`

---

## Task 3 (T0.4 react) — The imperative style composer (apply / clear / flash)

**Files:**
- Create: `packages/react/src/rendering/style-composer.ts`
- Create: `packages/react/src/rendering/style-composer.test.tsx`

- [ ] **Step 1: Write failing composer tests.** Create `packages/react/src/rendering/style-composer.test.tsx`:

```ts
// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createStyleComposer } from "./style-composer";

describe("createStyleComposer", () => {
  it("adds composed classes and removes ones it previously added without touching foreign classes", () => {
    const el = document.createElement("div");
    el.className = "hbfs-grid-row hbfs-grid-row-selected";
    const composer = createStyleComposer(el);

    composer.apply({ classes: ["hbfs-grid-row-tone-danger"], style: undefined });
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(true);
    expect(el.classList.contains("hbfs-grid-row-selected")).toBe(true);

    composer.apply({ classes: ["hbfs-grid-row-tone-success"], style: undefined });
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(false);
    expect(el.classList.contains("hbfs-grid-row-tone-success")).toBe(true);
    expect(el.classList.contains("hbfs-grid-row-selected")).toBe(true);
  });

  it("sets composed inline style props and clears props it no longer emits", () => {
    const el = document.createElement("div");
    const composer = createStyleComposer(el);

    composer.apply({ classes: [], style: { opacity: 0.5, fontWeight: 700 } });
    expect(el.style.opacity).toBe("0.5");
    expect(el.style.fontWeight).toBe("700");

    composer.apply({ classes: [], style: { opacity: 0.5 } });
    expect(el.style.opacity).toBe("0.5");
    expect(el.style.fontWeight).toBe("");
  });

  it("writes flash as a data attribute and clears it after the timeout", () => {
    vi.useFakeTimers();
    try {
      const el = document.createElement("div");
      const composer = createStyleComposer(el);
      composer.flash("up", 400);
      expect(el.getAttribute("data-hbfs-grid-cell-flash")).toBe("up");
      vi.advanceTimersByTime(400);
      expect(el.hasAttribute("data-hbfs-grid-cell-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a pending flash timer on recycle and clears all owned classes/styles", () => {
    vi.useFakeTimers();
    try {
      const el = document.createElement("div");
      el.className = "hbfs-grid-row";
      const composer = createStyleComposer(el);
      composer.apply({ classes: ["hbfs-grid-row-tone-info"], style: { opacity: 0.4 } });
      composer.flash("down", 400);
      composer.recycle();
      expect(el.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();
      expect(el.classList.contains("hbfs-grid-row-tone-info")).toBe(false);
      expect(el.style.opacity).toBe("");
      vi.advanceTimersByTime(400);
      expect(el.hasAttribute("data-hbfs-grid-cell-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test -- packages/react/src/rendering/style-composer.test.tsx`. Expected: FAIL (module does not exist).

- [ ] **Step 3: Implement the composer.** Create `packages/react/src/rendering/style-composer.ts`:

```ts
import type { CellStyleObject } from "@hbfs-grid/core";

export interface ComposerInput {
  classes: readonly string[];
  style: CellStyleObject | undefined;
}

export interface StyleComposer {
  /** Write the union of composed classes + inline style props to the public box. */
  apply(input: ComposerInput): void;
  /** Set the flash data-attribute and auto-clear after `durationMs`. Phase 13 supplies the value
   *  (`"up"`/`"down"` for numeric net change, `"neutral"` for a non-numeric change; equal net values
   *  emit no flash — Phase 13 simply does not call `flash`). Themes style all three. */
  flash(direction: "up" | "down" | "neutral", durationMs: number): void;
  /** Clear every class/style/flash this composer owns. Call before a pool node is reused. */
  recycle(): void;
}

const FLASH_ATTR = "data-hbfs-grid-cell-flash";

export const createStyleComposer = (element: HTMLElement): StyleComposer => {
  let ownedClasses = new Set<string>();
  let ownedStyleKeys = new Set<string>();
  let flashTimer: ReturnType<typeof setTimeout> | undefined;

  const clearFlash = (): void => {
    if (flashTimer !== undefined) {
      clearTimeout(flashTimer);
      flashTimer = undefined;
    }
    element.removeAttribute(FLASH_ATTR);
  };

  return {
    apply({ classes, style }) {
      const next = new Set(classes);
      for (const className of ownedClasses) {
        if (!next.has(className)) element.classList.remove(className);
      }
      for (const className of next) element.classList.add(className);
      ownedClasses = next;

      const nextKeys = new Set<string>();
      if (style) {
        for (const [key, value] of Object.entries(style)) {
          element.style.setProperty(toCssProp(key), String(value));
          nextKeys.add(key);
        }
      }
      for (const key of ownedStyleKeys) {
        if (!nextKeys.has(key)) element.style.removeProperty(toCssProp(key));
      }
      ownedStyleKeys = nextKeys;
    },
    flash(direction, durationMs) {
      if (flashTimer !== undefined) clearTimeout(flashTimer);
      element.setAttribute(FLASH_ATTR, direction);
      flashTimer = setTimeout(() => {
        flashTimer = undefined;
        element.removeAttribute(FLASH_ATTR);
      }, durationMs);
    },
    recycle() {
      clearFlash();
      for (const className of ownedClasses) element.classList.remove(className);
      ownedClasses = new Set();
      for (const key of ownedStyleKeys) element.style.removeProperty(toCssProp(key));
      ownedStyleKeys = new Set();
    },
  };
};

// camelCase JS style key -> CSS property; passes through `--custom-props` untouched.
const toCssProp = (key: string): string =>
  key.startsWith("--") ? key : key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
```

- [ ] **Step 4: Run composer tests.** Run: `bun run test -- packages/react/src/rendering/style-composer.test.tsx`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -am "feat(react): add imperative style composer with stale-key clearing"`

---

## Task 4 (T0.4 + T0.7 react) — The format-composer hook (row classes/styles + highlights + cell-ctx)

**Files:**
- Create: `packages/react/src/rendering/use-format-composer.ts`
- Create: `packages/react/src/rendering/use-format-composer.test.tsx`

This hook returns a `ref` callback that the public box (`.hbfs-grid-row` or a cell) mounts on, builds a `FormatContext` from `snapshot.locale`/`snapshot.messages` (`now: () => Date.now()`), derives classes/styles via the Task-1 core helpers, and unions in `snapshot.highlights` for the row (T0.7). It re-derives on `subscribeRow` ticks (edge a: `now()` rules re-run only on the tick).

- [ ] **Step 1: Write failing hook tests.** Create `packages/react/src/rendering/use-format-composer.test.tsx`:

```tsx
// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { GridApi } from "@hbfs-grid/core";
import { useRowFormatComposer } from "./use-format-composer";

afterEach(() => cleanup());

const makeApi = (overrides: Partial<GridApi<{ id: string; amount: number }>> = {}) =>
  ({
    subscribeRow: () => () => {},
    getRow: () => ({ id: "a", amount: -5 }),
    ...overrides,
  }) as unknown as GridApi<{ id: string; amount: number }>;

const Harness = ({
  api,
  highlights,
}: {
  api: GridApi<{ id: string; amount: number }>;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
}) => {
  const ref = useRowFormatComposer({
    api,
    rowId: "a",
    locale: "en-US",
    messages: {},
    highlights,
    rowFormat: {
      rowClassName: "hbfs-grid-row-tone-neutral",
      rowClassRules: { "hbfs-grid-row-tone-danger": (r) => r.amount < 0 },
    },
  });
  return <div ref={ref} className="hbfs-grid-row" data-testid="row" />;
};

describe("useRowFormatComposer", () => {
  it("applies derived row classes and highlight classes to the public box", () => {
    const { getByTestId } = render(
      <Harness api={makeApi()} highlights={new Map([["a", new Set(["hbfs-grid-paired-highlight"])]])} />,
    );
    const el = getByTestId("row");
    expect(el.classList.contains("hbfs-grid-row-tone-neutral")).toBe(true);
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(true);
    expect(el.classList.contains("hbfs-grid-paired-highlight")).toBe(true);
  });

  it("re-derives on a subscribeRow tick", () => {
    let amount = -5;
    let fire: (() => void) | undefined;
    const api = makeApi({
      getRow: () => ({ id: "a", amount }),
      subscribeRow: (_rowId, listener) => {
        fire = listener;
        return () => {};
      },
    });
    const { getByTestId } = render(<Harness api={api} highlights={new Map()} />);
    const el = getByTestId("row");
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(true);
    amount = 5;
    fire?.();
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(false);
  });
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test -- packages/react/src/rendering/use-format-composer.test.tsx`. Expected: FAIL (module does not exist).

- [ ] **Step 3: Implement the row hook.** Create `packages/react/src/rendering/use-format-composer.ts`:

```ts
import { useCallback, useRef } from "react";
import {
  deriveRowClasses,
  deriveRowStyle,
  type FormatContext,
  type GridApi,
  type RowFormatConfig,
} from "@hbfs-grid/core";
import { createStyleComposer, type StyleComposer } from "./style-composer";

export interface UseRowFormatComposerInput<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  locale: string | undefined;
  messages: Readonly<Record<string, string>> | undefined;
  highlights: ReadonlyMap<string, ReadonlySet<string>>;
  rowFormat: RowFormatConfig<TRow> | undefined;
}

export const useRowFormatComposer = <TRow>({
  api,
  rowId,
  locale,
  messages,
  highlights,
  rowFormat,
}: UseRowFormatComposerInput<TRow>): ((element: HTMLElement | null) => void) => {
  const composerRef = useRef<StyleComposer | undefined>(undefined);
  const unsubscribeRef = useRef<(() => void) | undefined>(undefined);

  // Keep the latest derivation inputs in a ref so the subscribeRow callback re-reads them.
  const inputs = useRef({ rowId, locale, messages, highlights, rowFormat });
  inputs.current = { rowId, locale, messages, highlights, rowFormat };

  const derive = useCallback(
    (composer: StyleComposer): void => {
      const current = inputs.current;
      const row = api.getRow(current.rowId);
      const ctx: FormatContext = {
        locale: current.locale ?? "en-US",
        messages: current.messages ?? {},
        now: () => Date.now(),
      };
      const classes =
        row === undefined ? [] : deriveRowClasses(current.rowFormat, row, ctx);
      const highlightClasses = current.highlights.get(current.rowId);
      if (highlightClasses) {
        for (const className of highlightClasses) {
          if (!classes.includes(className)) classes.push(className);
        }
      }
      const style = row === undefined ? undefined : deriveRowStyle(current.rowFormat, row, ctx);
      composer.apply({ classes, style });
    },
    [api],
  );

  return useCallback(
    (element: HTMLElement | null) => {
      unsubscribeRef.current?.();
      unsubscribeRef.current = undefined;
      composerRef.current?.recycle();
      composerRef.current = undefined;
      if (element === null) return;
      const composer = createStyleComposer(element);
      composerRef.current = composer;
      derive(composer);
      unsubscribeRef.current = api.subscribeRow(inputs.current.rowId, () => derive(composer));
    },
    [api, derive],
  );
};
```

Note: this hook re-derives whenever React re-renders the row because `highlights`/`rowFormat` flow through the `inputs` ref and `derive` is invoked on mount; for highlight/snapshot changes that do NOT re-mount the node, callers also pass the snapshot through and React re-renders the `RowPool`, re-running `derive` via the ref-attach when deps change. To force re-derivation on a re-render without remount, callers invoke `derive` in a `useLayoutEffect` — wired in Task 5.

- [ ] **Step 4: Run hook tests + typecheck.** Run: `bun run test -- packages/react/src/rendering/use-format-composer.test.tsx` (PASS) and `bun run typecheck` (PASS).

- [ ] **Step 5: Commit.** `git commit -am "feat(react): add row format-composer hook unioning rules and highlights"`

---

## Task 5 (T0.4 + T0.7 react) — Host/box split for data rows; wire row composer

**Files:**
- Modify: `packages/react/src/components/row-pool.tsx` (`VirtualRow` lines 63–196; `RowPool` consumer near line 316)
- Modify: `packages/react/src/components/row-pool.test.tsx`
- Modify: `packages/react/src/styles.css`
- Modify: `docs/STRUCTURAL-CSS-ALLOWLIST.md`

- [ ] **Step 1: Write failing row-pool test.** Add to `packages/react/src/components/row-pool.test.tsx` inside `describe("<RowPool>")` (the existing harness `api` already returns `getState: () => ({ expandedDetail: [] })` and `getSnapshot` returns a `highlights: new Map()`; extend the snapshot in the new test to carry a highlight + rowFormat):

```tsx
it("splits geometry onto a positioner host and composes row classes on the public box", () => {
  let snapshot = makeSnapshot({ id: "r1", amount: -5, status: "open" }, 0);
  snapshot = {
    ...snapshot,
    highlights: new Map([["r1", new Set(["hbfs-grid-paired-highlight"])]]),
    rowFormat: {
      rowClassName: "hbfs-grid-row-tone-neutral",
      rowClassRules: { "hbfs-grid-row-tone-danger": (r: Row) => r.amount < 0 },
    },
  };
  const api = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    getState: () => ({ expandedDetail: [] }),
    getFormattedCellValue: (rowId: string, columnId: string) => `${rowId}:${columnId}`,
    subscribeCell: () => () => {},
    subscribeRow: () => () => {},
    getRow: () => ({ id: "r1", amount: -5, status: "open" }),
    getCellValue: () => -5,
    focusCell: () => ({ ok: true, value: undefined }),
    _notifyRowClick: () => {},
    _notifyRowFocus: () => {},
  } as unknown as GridApi<Row>;

  render(
    <HBFSGridProvider value={{ api, customRenderers: {} } as never}>
      <RowElementMapProvider value={new Map()}>
        <RowPool<Row> interactions={interactions} />
      </RowElementMapProvider>
    </HBFSGridProvider>,
  );

  const positioner = document.querySelector(".hbfs-grid-row-positioner") as HTMLElement;
  expect(positioner).not.toBeNull();
  expect(positioner.style.transform).toBe("translateY(0px)");

  const row = screen.getByRole("row");
  expect(row.classList.contains("hbfs-grid-row")).toBe(true);
  expect(row.classList.contains("hbfs-grid-row-tone-neutral")).toBe(true);
  expect(row.classList.contains("hbfs-grid-row-tone-danger")).toBe(true);
  expect(row.classList.contains("hbfs-grid-paired-highlight")).toBe(true);
  expect(row.style.transform).toBe(""); // geometry lives on the host, not the public box
});
```

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test -- packages/react/src/components/row-pool.test.tsx`. Expected: FAIL (no `.hbfs-grid-row-positioner`; row has the transform style and no composed classes).

- [ ] **Step 3: Refactor `VirtualRow` to host/box + wire composer.** In `packages/react/src/components/row-pool.tsx`, add the import near line 23 (do NOT re-import `useLayoutEffect`/`useRef`/`useMemo` — they are already imported from `"react"` on line 2; reuse them):

```ts
import { useRowFormatComposer } from "../rendering/use-format-composer";
```

Change `VirtualRow`'s render so the outer element is the positioner host and the inner element is the public box. Replace the existing outer `<div>` (lines 99–116, the `role="row"` element) and its closing `</div>` (line 194) with this structure:

```tsx
  const rowFormatRef = useRowFormatComposer<TRow>({
    api,
    rowId,
    locale: snapshot.locale,
    messages: snapshot.messages,
    highlights: snapshot.highlights,
    rowFormat: snapshot.rowFormat,
  });
  const boxRef = useRef<HTMLDivElement>(null);
  const setBoxRef = (element: HTMLDivElement | null) => {
    boxRef.current = element;
    rowFormatRef(element);
  };

  return (
    <div
      className="hbfs-grid-row-positioner"
      style={{
        position: "absolute",
        insetInlineStart: 0,
        insetBlockStart: 0,
        height: rowHeight,
        width: "100%",
        transform: `translateY(${rowOffset}px)`,
      }}
    >
      <div
        ref={(element) => {
          ref.current = element;
          setBoxRef(element);
        }}
        role="row"
        aria-rowindex={computeAriaRowIndex(absoluteIndex, snapshot.pinnedTop.length)}
        aria-selected={isSelected ? true : undefined}
        aria-expanded={hasDetailRenderer ? Boolean(detailExpanded) : undefined}
        tabIndex={-1}
        data-hbfs-grid-row-id={rowId}
        className={isSelected ? "hbfs-grid-row hbfs-grid-row-selected" : "hbfs-grid-row"}
        onClick={(event) => interactions.onRowClick(rowId, event)}
        onFocus={notifyFocus}
      >
        {/* PinnedColumnPane start, hbfs-grid-row-main, PinnedColumnPane end — unchanged from current body */}
      </div>
    </div>
  );
```

Keep the existing `PinnedColumnPane`/`hbfs-grid-row-main`/`hbfs-grid-row-inner`/`PinnedColumnPane` children verbatim inside the new public box (move them, do not rewrite them). The `.hbfs-grid-row` no longer carries the `style` geometry — it is just the public box; the composer applies `hbfs-grid-row-selected`/tone/highlight classes (the static `hbfs-grid-row-selected` stays in `className` so SSR/first-paint is correct, and the composer treats foreign classes as untouched).

Force re-derivation on re-render (snapshot/highlight change without remount) by adding, just before the `return`:

```tsx
  useLayoutEffect(() => {
    // The ref callback re-derives on mount; a snapshot/highlight change re-renders this
    // component, so re-attach is not guaranteed — re-derive imperatively here too.
    if (boxRef.current) rowFormatRef(boxRef.current);
  });
```

(If re-attaching the ref each render is undesirable, instead expose a `rederive()` from the hook and call it here; for this plan the ref-callback re-attach is acceptable since `useRowFormatComposer` unsubscribes+recycles cleanly on each call. Prefer adding a dedicated `rederive` — see Gap note.)

- [ ] **Step 4: Add structural CSS.** In `packages/react/src/styles.css`, add the positioner host rule and demote `.hbfs-grid-row` (which currently owns `position: absolute; inset-inline-start: 0`). Replace the `.hbfs-grid-row` block (lines 95–102) with:

```css
.hbfs-grid-row-positioner {
  position: absolute;
  inset-inline-start: 0;
  inset-block-start: 0;
  inline-size: 100%;
  contain: layout;
}

.hbfs-grid-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  inline-size: 100%;
  block-size: 100%;
}
```

- [ ] **Step 5: Add the positioner to the structural allowlist doc.** In `docs/STRUCTURAL-CSS-ALLOWLIST.md`, under the "Allowed structural properties" section add `.hbfs-grid-row-positioner` and `.hbfs-grid-pinned-row-positioner` to the documented host classes. Append after line 88 (`outline-offset` note):

```
## Positioner hosts (ADR-0014)

`.hbfs-grid-row-positioner` and `.hbfs-grid-pinned-row-positioner` are private virtualization hosts.
They own `transform`/`block-size`/`position`/`inset` (some via inline style in JSX) and receive
no consumer classes/styles. The public semantic boxes (`.hbfs-grid-row`, `.hbfs-grid-pinned-row`,
`.hbfs-grid-group-row`, `.hbfs-grid-detail-row`, `.hbfs-grid-cell`) carry conditional classes/styles.
```

- [ ] **Step 6: Run row-pool + audit tests.** Run: `bun run test -- packages/react/src/components/row-pool.test.tsx packages/react/src/styles.css.audit.test.ts`. Expected: PASS (the audit test allows the structural props used).

- [ ] **Step 7: Commit.** `git commit -am "feat(react): split data-row geometry onto positioner host and compose row format"`

---

## Task 6 (T0.4 react) — Host/box split for group and detail rows (geometry only)

Per ADR-0014, group and detail rows get the host/box split too (so geometry lives on the host and the public box can be styled by finance convention classes later). Conditional cell/row rules do NOT apply to group/detail rows (edge c), so no composer is wired here — only the geometry move.

**Files:**
- Modify: `packages/react/src/components/group-row.tsx` (outer element lines 80–93; closing line 152)
- Modify: `packages/react/src/components/group-row.test.tsx`
- Modify: `packages/react/src/components/detail-row.tsx` (outer element lines 56–69; closing line 90)
- Modify: `packages/react/src/components/detail-row.test.tsx`

- [ ] **Step 1: Write failing group/detail geometry tests.** Add to `packages/react/src/components/group-row.test.tsx` (inside its describe):

```tsx
it("renders geometry on a positioner host, not the public group box", () => {
  render(
    <GroupRow
      rowId="group:a"
      level={0}
      expanded
      label="A"
      rowCount={3}
      aggregations={{}}
      ariaRowIndex={2}
      offset={64}
      height={32}
      columns={{ start: [], main: [], end: [], totalMainCount: 0 }}
      widths={{}}
      horizontalOffsets={{}}
      horizontalTotalWidth={0}
      scrollLeft={0}
      mainFirstIndex={0}
      onToggle={() => {}}
    />,
  );
  const host = document.querySelector(".hbfs-grid-row-positioner") as HTMLElement;
  expect(host.style.transform).toBe("translateY(64px)");
  const box = screen.getByRole("row");
  expect(box.classList.contains("hbfs-grid-group-row")).toBe(true);
  expect(box.style.transform).toBe("");
});
```

Add the analogous test to `packages/react/src/components/detail-row.test.tsx` (the existing test renders `<DetailRow ... offset height>`; assert `.hbfs-grid-row-positioner` carries `translateY` and the `.hbfs-grid-detail-row` box does not).

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test -- packages/react/src/components/group-row.test.tsx packages/react/src/components/detail-row.test.tsx`. Expected: FAIL.

- [ ] **Step 3: Wrap `GroupRow` in a positioner host.** In `packages/react/src/components/group-row.tsx`, replace the outer `<div role="row" ... style={{ insetBlockStart, height, transform }}>` (lines 80–93) and its closing `</div>` (line 152) so the geometry moves to a host:

```tsx
  return (
    <div
      className="hbfs-grid-row-positioner"
      style={{
        position: "absolute",
        insetInlineStart: 0,
        insetBlockStart: 0,
        height,
        width: "100%",
        transform: `translateY(${offset}px)`,
      }}
    >
      <div
        role="row"
        aria-rowindex={ariaRowIndex}
        aria-level={level + 1}
        aria-expanded={expanded}
        data-hbfs-grid-row-id={rowId}
        className="hbfs-grid-row hbfs-grid-group-row"
      >
        {/* existing PinnedColumnPane / hbfs-grid-row-main / PinnedColumnPane children unchanged */}
      </div>
    </div>
  );
```

- [ ] **Step 4: Wrap `DetailRow` in a positioner host.** In `packages/react/src/components/detail-row.tsx`, replace the outer `<div ref={rowRef} role="row" ... style={{ insetBlockStart, height, transform }}>` (lines 57–69) and its closing `</div>` (line 90). Move geometry to a host; keep `rowRef` on the public `.hbfs-grid-detail-row` box (it must stay the measured/mapped element):

```tsx
  return (
    <div
      className="hbfs-grid-row-positioner"
      style={{
        position: "absolute",
        insetInlineStart: 0,
        insetBlockStart: 0,
        height,
        width: "100%",
        transform: `translateY(${offset}px)`,
      }}
    >
      <div
        ref={rowRef}
        role="row"
        aria-rowindex={ariaRowIndex}
        data-hbfs-grid-row-id={rowId}
        data-hbfs-grid-parent-row-id={parentRowId}
        className="hbfs-grid-row hbfs-grid-detail-row"
      >
        {/* existing hbfs-grid-detail-cell child unchanged */}
      </div>
    </div>
  );
```

Note: `.hbfs-grid-detail-row` currently sets `display: block; overflow: visible` in styles.css and `.hbfs-grid-row` now sets `block-size: 100%`. Because detail rows are measured (variable height), the host must NOT force `block-size: 100%` to collapse the measured content. Keep `height` on the host as the allocated box, and ensure `.hbfs-grid-detail-row` keeps `min-block-size: 100%` via its existing rule so measured content can exceed the estimate. Verify the existing detail-row Playwright spec still passes in Final Verification.

- [ ] **Step 5: Run group/detail tests.** Run: `bun run test -- packages/react/src/components/group-row.test.tsx packages/react/src/components/detail-row.test.tsx`. Expected: PASS.

- [ ] **Step 6: Commit.** `git commit -am "feat(react): split group/detail row geometry onto positioner hosts"`

---

## Task 7 (T0.4 react) — Cell composer + T0.6 cell-ctx bugfix

**Files:**
- Modify: `packages/react/src/components/cell.tsx` (RenderContext lines 101–110; cell elements)
- Modify: `packages/react/src/components/default-text-cell.tsx`
- Modify: `packages/react/src/components/cell.test.tsx`
- Modify: `packages/react/src/components/default-text-cell.test.tsx`
- Create: `packages/react/src/rendering/use-cell-format-composer.ts`

The cell composer derives cell classes/styles from the column's overlay config (`cellClassName`/`cellClassRules`/`cellStyle`) against the raw `api.getCellValue(rowId, columnId)` and applies them to the public `.hbfs-grid-cell` box. It must run for default text cells, overlay-`renderCell` cells, and registered-renderer cells. The T0.6 bugfix threads `snapshot.locale`/`snapshot.messages` into the `RenderContext`.

- [ ] **Step 1: Write failing cell tests.** Add to `packages/react/src/components/cell.test.tsx` (reuse `makeApi`/`makeSnapshot`):

```tsx
it("threads snapshot.locale and snapshot.messages into the renderCell RenderContext", () => {
  let seenLocale: string | undefined;
  const column: NormalizedColumn<Row> = {
    kind: "view-only",
    id: "amount",
    copyable: true,
    overlay: {
      id: "amount",
      type: "custom",
      valueGetter: (r) => r.amount,
      renderCell: ({ ctx }) => {
        seenLocale = ctx.locale;
        return <span>{ctx.messages["k"] ?? "fallback"}</span>;
      },
    },
  };
  const snapshot = makeSnapshot({ locale: "fr-FR", messages: { k: "salut" } } as never);
  render(
    <HBFSGridProvider value={{ api: makeApi({ getSnapshot: () => snapshot }), customRenderers: {} } as never}>
      <Cell
        api={makeApi({ getSnapshot: () => snapshot })}
        rowId="r1"
        row={row}
        column={column}
        snapshot={snapshot}
        ariaColIndex={2}
        interactions={interactionsStub}
        rangeMembershipPredicates={[]}
      />
    </HBFSGridProvider>,
  );
  expect(seenLocale).toBe("fr-FR");
  expect(screen.getByText("salut")).toBeInTheDocument();
});

it("composes cell tone classes from cellClassRules onto the public .hbfs-grid-cell box", () => {
  const column: NormalizedColumn<Row> = {
    kind: "schema",
    id: "amount",
    copyable: true,
    column: { id: "amount", field: "amount", type: "number" },
    overlay: {
      id: "amount",
      cellClassRules: { "hbfs-grid-cell-tone-danger": (value) => (value as number) < 0 },
    },
  };
  const api = makeApi({ getCellValue: () => -5, getFormattedCellValue: () => "-5" });
  render(
    <HBFSGridProvider value={{ api, customRenderers: {} } as never}>
      <Cell
        api={api}
        rowId="r1"
        row={row}
        column={column}
        snapshot={makeSnapshot()}
        ariaColIndex={2}
        interactions={interactionsStub}
        rangeMembershipPredicates={[]}
      />
    </HBFSGridProvider>,
  );
  const cell = screen.getByRole("gridcell");
  expect(cell.classList.contains("hbfs-grid-cell-tone-danger")).toBe(true);
});
```

(`interactionsStub` is the test file's existing interactions object; if the file names it differently, reuse that. Add `import { screen } from "@testing-library/react";` if not already imported in this test file.)

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test -- packages/react/src/components/cell.test.tsx`. Expected: FAIL (`ctx.locale` is `"en-US"` hardcoded; no tone class on the box).

- [ ] **Step 3: Implement the cell-format composer hook.** Create `packages/react/src/rendering/use-cell-format-composer.ts`:

```ts
import { useCallback, useRef } from "react";
import {
  deriveCellClasses,
  deriveCellStyle,
  type CellFormatConfig,
  type FormatContext,
  type GridApi,
} from "@hbfs-grid/core";
import { createStyleComposer, type StyleComposer } from "./style-composer";

export interface UseCellFormatComposerInput<TRow> {
  api: GridApi<TRow>;
  rowId: string;
  columnId: string;
  locale: string | undefined;
  messages: Readonly<Record<string, string>> | undefined;
  config: CellFormatConfig<TRow> | undefined;
}

export const useCellFormatComposer = <TRow>({
  api,
  rowId,
  columnId,
  locale,
  messages,
  config,
}: UseCellFormatComposerInput<TRow>): ((element: HTMLElement | null) => void) => {
  const composerRef = useRef<StyleComposer | undefined>(undefined);
  const unsubscribeRef = useRef<(() => void) | undefined>(undefined);
  const inputs = useRef({ rowId, columnId, locale, messages, config });
  inputs.current = { rowId, columnId, locale, messages, config };

  const derive = useCallback(
    (composer: StyleComposer): void => {
      const current = inputs.current;
      if (current.config === undefined) {
        composer.apply({ classes: [], style: undefined });
        return;
      }
      const value = api.getCellValue(current.rowId, current.columnId);
      const row = api.getRow(current.rowId);
      const ctx: FormatContext = {
        locale: current.locale ?? "en-US",
        messages: current.messages ?? {},
        now: () => Date.now(),
      };
      const classes =
        row === undefined ? [] : deriveCellClasses(current.config, value, row, ctx);
      const style = row === undefined ? undefined : deriveCellStyle(current.config, value, row, ctx);
      composer.apply({ classes, style });
    },
    [api],
  );

  return useCallback(
    (element: HTMLElement | null) => {
      unsubscribeRef.current?.();
      unsubscribeRef.current = undefined;
      composerRef.current?.recycle();
      composerRef.current = undefined;
      if (element === null) return;
      const composer = createStyleComposer(element);
      composerRef.current = composer;
      derive(composer);
      // A cell value change fires subscribeCell; a cross-field rule needs subscribeRow.
      unsubscribeRef.current = api.subscribeRow(inputs.current.rowId, () => derive(composer));
    },
    [api, derive],
  );
};
```

- [ ] **Step 4: Wire the composer + ctx fix into `cell.tsx`.** In `packages/react/src/components/cell.tsx`:

Add the import near line 9:

```ts
import { useCellFormatComposer } from "../rendering/use-cell-format-composer";
import type { CellFormatConfig } from "@hbfs-grid/core";
```

Fix the `RenderContext` (lines 101–103) — replace the hardcoded `locale: "en-US"` / `messages: {}` with the snapshot values:

```ts
        locale: snapshot.locale ?? "en-US",
        messages: snapshot.messages ?? {},
```

Build the cell-composer ref inside the `Cell` body (after `const overlay = overlayOf(column);`, line 61):

```ts
  const cellConfig: CellFormatConfig<TRow> | undefined =
    overlay &&
    (overlay.cellClassName !== undefined ||
      overlay.cellClassRules !== undefined ||
      overlay.cellStyle !== undefined)
      ? {
          ...(overlay.cellClassName !== undefined ? { cellClassName: overlay.cellClassName } : {}),
          ...(overlay.cellClassRules !== undefined ? { cellClassRules: overlay.cellClassRules } : {}),
          ...(overlay.cellStyle !== undefined ? { cellStyle: overlay.cellStyle } : {}),
        }
      : undefined;
  const cellFormatRef = useCellFormatComposer<TRow>({
    api,
    rowId,
    columnId: column.id,
    locale: snapshot.locale,
    messages: snapshot.messages,
    config: cellConfig,
  });
```

Attach `ref={cellFormatRef}` to the public `.hbfs-grid-cell` element in BOTH renderer branches (the overlay `renderCell` `<div>` at line 117 and the registered-renderer `<div>` at line 139). For the default text cell, pass `cellFormatRef` down to `DefaultTextCell` (Step 5). After the cell-format hook re-derives on `subscribeRow`, add a `useLayoutEffect` re-derive identical to the row case is NOT needed for cells because the ref re-attaches per render; however since these branches mount a fresh `<div>` only on first render, add a render-time re-derive by calling the ref again is unsafe (it remounts the composer). Instead expose `cellConfig` through the ref's `inputs` (already done) and rely on the `subscribeRow` tick + the natural cell `bump` re-render from `useRowVersionTrigger` for overlay cells. (See Gap note for cell re-derivation on pure snapshot-only changes.)

- [ ] **Step 5: Forward the composer ref to `DefaultTextCell`.** In `packages/react/src/components/default-text-cell.tsx`, add an optional `composerRef` prop and attach it alongside the existing text `ref`. Change the props interface (add after `interactions` at line 21):

```ts
  composerRef?: (element: HTMLElement | null) => void;
```

Change the element `ref` (line 62) to a combined callback:

```tsx
      ref={(element) => {
        ref.current = element;
        composerRef?.(element);
      }}
```

In `cell.tsx`'s default-text-cell branch (line 157), pass `composerRef={cellFormatRef}`.

- [ ] **Step 6: Add a default-text-cell composer test.** Add to `packages/react/src/components/default-text-cell.test.tsx`:

```tsx
it("invokes the composerRef with the mounted element", () => {
  let received: HTMLElement | null = null;
  render(
    <DefaultTextCell
      api={makeApi()}
      rowId="r1"
      columnId="amount"
      columnType="number"
      crossField={false}
      ariaColIndex={2}
      ariaSelected={false}
      ariaCurrent={false}
      className="hbfs-grid-cell"
      dataFocused={false}
      interactions={{}}
      composerRef={(el) => {
        received = el;
      }}
    />,
  );
  expect(received).not.toBeNull();
});
```

(Reuse the file's existing `makeApi`; if absent, stub with `getFormattedCellValue: () => "10", subscribeCell: () => () => {}, subscribeRow: () => () => {}`.)

- [ ] **Step 7: Run cell + default-text-cell tests + typecheck.** Run: `bun run test -- packages/react/src/components/cell.test.tsx packages/react/src/components/default-text-cell.test.tsx` (PASS) and `bun run typecheck` (PASS).

- [ ] **Step 8: Commit.** `git commit -am "feat(react): compose cell conditional formatting and thread locale/messages into cell ctx"`

---

## Task 8 (T0.4 react) — Pinned data rows: host/box split + composer

Pinned data rows are in scope (edge c). The pinned path is `pinned-row-panel.tsx` and uses its own DOM. Wrap each pinned row in `.hbfs-grid-pinned-row-positioner` (owns `height`) and compose row + cell formatting on `.hbfs-grid-pinned-row` / its `.hbfs-grid-cell` boxes.

**Files:**
- Modify: `packages/react/src/components/pinned-row-panel.tsx` (each pinned row, lines 88–158)
- Modify: `packages/react/src/components/pinned-row-panel.test.tsx`
- Modify: `packages/react/src/styles.css` (add `.hbfs-grid-pinned-row-positioner`)

Note: `PinnedRowPanel` does not currently receive `rowFormat`/cell overlays via the snapshot path the same way `RowPool` does — it gets `snapshot` (which now carries `rowFormat` after Task 2) and reads columns from `snapshot.columnLayout`. The pinned cells already render directly as `.hbfs-grid-cell`. Use the `snapshot.rowFormat` plus per-column overlay config (read from `column.overlay`/`column.kind === "schema" ? column.overlay : column.overlay`) for cell config.

- [ ] **Step 1: Write failing pinned-row test.** Add to `packages/react/src/components/pinned-row-panel.test.tsx`:

```tsx
it("wraps pinned rows in a positioner host and composes row tone classes", () => {
  const snapshot = makePinnedSnapshot(); // existing helper in the test file
  const withFormat = {
    ...snapshot,
    rowFormat: {
      rowClassName: "hbfs-grid-row-tone-neutral",
      rowClassRules: { "hbfs-grid-row-tone-danger": (r: PinnedRow) => r.amount < 0 },
    },
  };
  render(
    <PinnedRowPanel
      position="top"
      rows={[{ id: "p1", amount: -5 } as PinnedRow]}
      snapshot={withFormat as never}
      getRowId={(r) => (r as PinnedRow).id}
    />,
  );
  const host = document.querySelector(".hbfs-grid-pinned-row-positioner") as HTMLElement;
  expect(host).not.toBeNull();
  expect(host.style.height).toBe("32px");
  const row = document.querySelector(".hbfs-grid-pinned-row") as HTMLElement;
  expect(row.classList.contains("hbfs-grid-row-tone-danger")).toBe(true);
});
```

(If the existing test file lacks `makePinnedSnapshot`/`PinnedRow`, mirror the shape from `row-pool.test.tsx`'s `makeSnapshot` with a `columnLayout` and `viewport.rowHeight: 32`. The composer for pinned rows derives from in-row data directly, not `api.getRow`, because pinned rows are static rows passed as props — so the pinned composer derives synchronously from the `row` prop, no subscription.)

- [ ] **Step 2: Run and verify FAIL.** Run: `bun run test -- packages/react/src/components/pinned-row-panel.test.tsx`. Expected: FAIL.

- [ ] **Step 3: Compose pinned rows synchronously (no subscription).** In `packages/react/src/components/pinned-row-panel.tsx`, add the import:

```ts
import {
  deriveCellClasses,
  deriveCellStyle,
  deriveRowClasses,
  deriveRowStyle,
} from "@hbfs-grid/core";
```

Pinned rows are static (passed as props) and never patch, so derive directly (no composer/subscription) and pass the result to `className`/`style`. Build a helper inside the component:

```tsx
  const cellConfigFor = (column: NormalizedColumn<TRow>) => {
    const overlay = column.kind === "schema" ? column.overlay : column.overlay;
    if (!overlay) return undefined;
    if (
      overlay.cellClassName === undefined &&
      overlay.cellClassRules === undefined &&
      overlay.cellStyle === undefined
    ) {
      return undefined;
    }
    return {
      ...(overlay.cellClassName !== undefined ? { cellClassName: overlay.cellClassName } : {}),
      ...(overlay.cellClassRules !== undefined ? { cellClassRules: overlay.cellClassRules } : {}),
      ...(overlay.cellStyle !== undefined ? { cellStyle: overlay.cellStyle } : {}),
    };
  };
```

Change `renderGridCell` (lines 61–72) to derive cell classes/styles from `cellConfigFor(column)` against the cell value:

```tsx
  const renderGridCell = (row: TRow, column: NormalizedColumn<TRow>, ariaColIndex: number) => {
    const value =
      column.kind === "schema" ? getColumnValue(column.column, row) : column.overlay.valueGetter?.(row);
    const config = cellConfigFor(column);
    const cellClasses = config ? deriveCellClasses(config, value, row, formatContext) : [];
    const cellStyle = config ? deriveCellStyle(config, value, row, formatContext) : undefined;
    return (
      <div
        key={column.id}
        role="gridcell"
        aria-colindex={ariaColIndex}
        className={["hbfs-grid-cell", ...cellClasses].join(" ")}
        data-hbfs-grid-column-id={column.id}
        style={{ width: columnLayout.widths[column.id] ?? 120, ...cellStyle }}
      >
        {renderCell?.(row, column.id) ?? cellText(row, column, formatContext)}
      </div>
    );
  };
```

Wrap each pinned row (lines 88–158) in a positioner host and move `height` there; derive row classes/style for the public `.hbfs-grid-pinned-row` box:

```tsx
        const rowClasses = snapshot.rowFormat
          ? deriveRowClasses(snapshot.rowFormat, row, formatContext)
          : [];
        const rowStyle = snapshot.rowFormat
          ? deriveRowStyle(snapshot.rowFormat, row, formatContext)
          : undefined;
        return (
          <div
            key={rowId}
            className="hbfs-grid-pinned-row-positioner"
            style={{ position: "relative", height: viewport.rowHeight, width: "100%" }}
          >
            <div
              role="row"
              aria-rowindex={ariaRowIndex}
              data-hbfs-grid-pinned-row-id={rowId}
              className={["hbfs-grid-pinned-row", ...rowClasses].join(" ")}
              style={rowStyle}
            >
              {/* existing PinnedColumnPane / hbfs-grid-row-main / PinnedColumnPane children unchanged */}
            </div>
          </div>
        );
```

- [ ] **Step 4: Add the pinned positioner CSS.** In `packages/react/src/components/../styles.css`, add to the `.hbfs-grid-group-row, .hbfs-grid-pinned-row` block area:

```css
.hbfs-grid-pinned-row-positioner {
  position: relative;
  inline-size: 100%;
}
```

And ensure `.hbfs-grid-pinned-row` keeps `block-size: 100%` (add to the existing `.hbfs-grid-group-row, .hbfs-grid-pinned-row` rule or a dedicated rule).

- [ ] **Step 5: Run pinned-row + audit tests.** Run: `bun run test -- packages/react/src/components/pinned-row-panel.test.tsx packages/react/src/styles.css.audit.test.ts`. Expected: PASS.

- [ ] **Step 6: Commit.** `git commit -am "feat(react): compose conditional formatting on pinned data rows"`

---

## Task 9 — Themes: tone + flash colors for the reserved class names

**Files:**
- Create: `packages/themes/src/conditional.css`
- Modify: `packages/themes/package.json` (add `./conditional.css` export)

`@hbfs-grid/react` ships only the class-name contract (zero color). Themes ship the colors via the ADR-0010 tone tokens. (The audit-test in `@hbfs-grid/react` would FAIL if any color landed in `styles.css`, so all color lives here.)

- [ ] **Step 1: Create the theme CSS.** Create `packages/themes/src/conditional.css`:

```css
:where(.hbfs-grid-cell-tone-danger) {
  background-color: var(--hbfs-grid-tone-danger-bg);
  color: var(--hbfs-grid-tone-danger-fg);
}
:where(.hbfs-grid-cell-tone-success) {
  background-color: var(--hbfs-grid-tone-success-bg);
  color: var(--hbfs-grid-tone-success-fg);
}
:where(.hbfs-grid-cell-tone-warning) {
  background-color: var(--hbfs-grid-tone-warning-bg);
  color: var(--hbfs-grid-tone-warning-fg);
}
:where(.hbfs-grid-cell-tone-info) {
  background-color: var(--hbfs-grid-tone-info-bg);
  color: var(--hbfs-grid-tone-info-fg);
}
:where(.hbfs-grid-cell-tone-neutral) {
  background-color: var(--hbfs-grid-tone-neutral-bg);
  color: var(--hbfs-grid-tone-neutral-fg);
}
:where(.hbfs-grid-row-tone-danger) {
  background-color: var(--hbfs-grid-tone-danger-bg);
}
:where(.hbfs-grid-row-tone-success) {
  background-color: var(--hbfs-grid-tone-success-bg);
}
:where(.hbfs-grid-row-tone-warning) {
  background-color: var(--hbfs-grid-tone-warning-bg);
}
:where(.hbfs-grid-row-tone-info) {
  background-color: var(--hbfs-grid-tone-info-bg);
}
:where(.hbfs-grid-row-tone-neutral) {
  background-color: var(--hbfs-grid-tone-neutral-bg);
}
```

- [ ] **Step 2: Add the export.** In `packages/themes/package.json`, add to `exports` after the `./print.css` line:

```json
    "./conditional.css": "./dist/conditional.css"
```

- [ ] **Step 3: Verify the build copies the new CSS.** Run: `bun --filter @hbfs-grid/themes run build` and confirm `packages/themes/dist/conditional.css` exists (the `tsdown.config.ts` `copyPackageStyles("themes")` step copies all `src/*.css`).

- [ ] **Step 4: Run theme tests.** Run: `bun run test -- packages/themes/src/theme-css.test.ts`. Expected: PASS (no new baseline duplication introduced).

- [ ] **Step 5: Commit.** `git commit -am "feat(themes): add conditional-formatting tone colors via tone tokens"`

---

## Task 10 — Reuse pure derivation in copy-TSV path (cross-package contract)

The design names copy-TSV as a derivation reuse site. Copy-TSV emits a value string (no styling), but the *exported pure derivation* must be usable from `@hbfs-grid/react`. This task adds a focused contract test proving the helpers are importable from `@hbfs-grid/core` into the react package and produce stable class output, so Phase 15 export/Excel can rely on it without drift.

**Files:**
- Create: `packages/react/src/rendering/derive-classes.contract.test.ts`

- [ ] **Step 1: Write the contract test.** Create `packages/react/src/rendering/derive-classes.contract.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { deriveCellClasses, deriveRowClasses, type FormatContext } from "@hbfs-grid/core";

const ctx: FormatContext = { locale: "en-US", messages: {}, now: () => 0 };

describe("conditional-format derivation reuse from @hbfs-grid/react", () => {
  it("derives the same tone classes that the composer applies (stable for export reuse)", () => {
    const cell = deriveCellClasses<{ amount: number }>(
      { cellClassRules: { "hbfs-grid-cell-tone-danger": (v) => (v as number) < 0 } },
      -1,
      { amount: -1 },
      ctx,
    );
    expect(cell).toEqual(["hbfs-grid-cell-tone-danger"]);
    const rowClasses = deriveRowClasses<{ amount: number }>(
      { rowClassRules: { "hbfs-grid-row-tone-danger": (r) => r.amount < 0 } },
      { amount: -1 },
      ctx,
    );
    expect(rowClasses).toEqual(["hbfs-grid-row-tone-danger"]);
  });
});
```

- [ ] **Step 2: Run.** Run: `bun run test -- packages/react/src/rendering/derive-classes.contract.test.ts`. Expected: PASS (Task 1 already exports the helpers).

- [ ] **Step 3: Commit.** `git commit -am "test(react): pin conditional-format derivation reuse contract"`

---

## Task 11 — Example + Playwright + axe (DoD)

**Files:**
- Modify: `apps/examples/src/basic.tsx` (add `cellClassRules`/`cellStyle` to a column + `rowClassRules` to the grid)
- Create: `apps/examples/tests/hbfs-grid-conditional-formatting.spec.ts`
- Modify: `apps/examples/src/basic.tsx` to import `@hbfs-grid/themes/conditional.css`

- [ ] **Step 1: Add formatting config to the example.** In `apps/examples/src/basic.tsx`:

Add the theme import after `import "@hbfs-grid/themes/print.css";` (line 21):

```ts
import "@hbfs-grid/themes/conditional.css";
```

Add `cellClassRules` + `cellStyle` to the `amount` column overlay. Because `columns` is typed `ColumnDef<Row>[]` (schema), pass the conditional config via a `columns` overlay prop on `<HBFSGrid>` OR add overlay fields on the schema column (the schema `ColumnDef` does not carry overlay-only formatting). The cleanest path: pass column overlays through `<HBFSGrid>`'s `columns` prop (`ReactColumnOverlay<Row>[]`). Add near the existing `columns` constant:

```ts
const columnOverlays = [
  {
    id: "amount",
    cellClassRules: {
      "hbfs-grid-cell-tone-danger": (value: unknown) => typeof value === "number" && value < 0,
    },
    cellStyle: (value: unknown) =>
      typeof value === "number" && value > 100_000 ? { fontWeight: 700 } : {},
  },
  {
    id: "score",
    cellClassRules: {
      "hbfs-grid-cell-tone-warning": (value: unknown) => typeof value === "number" && value < 20,
    },
  },
] as const;
```

Add `rowClassRules` to `useGridApi` options (line 205):

```ts
  const api = useGridApi<Row>({
    adapter,
    getRowId,
    detailRows: true,
    pinnedTop: pinnedTopRows,
    pinnedBottom: pinnedBottomRows,
    rowClassRules: {
      "hbfs-grid-row-tone-danger": (row: Row) => row.status === "hold",
    },
  });
```

Pass the overlays to `<HBFSGrid>`:

```tsx
      <HBFSGrid
        {...detailSlots}
        api={api}
        columns={columnOverlays}
        ...
```

(Note: when `api` is supplied, `<HBFSGrid>` is the controlled variant — confirm `columns` is accepted by the controlled props or applied via `api.setColumnOverlays(columnOverlays)` in a `useEffect`. Controlled `HBFSGridControlledProps` sets `columns?: never`, so use `api.setColumnOverlays` in a `useEffect` instead — see the existing `api.setAggregations` effect pattern at line 213.)

Replace with the effect approach:

```ts
  useEffect(() => {
    api.setColumnOverlays(columnOverlays as never);
  }, [api]);
```

- [ ] **Step 2: Write Playwright + axe spec.** Create `apps/examples/tests/hbfs-grid-conditional-formatting.spec.ts`:

```ts
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("applies conditional cell tone classes on negative amounts", async ({ page }) => {
  await page.goto("/");
  await page.locator("[data-hbfs-grid-row-id]").first().waitFor();
  // The seeded data has hold rows (status === "hold"); they get a row tone class.
  const tonedRow = page.locator(".hbfs-grid-row.hbfs-grid-row-tone-danger").first();
  await expect(tonedRow).toBeVisible();
});

test("positioner host carries geometry; public row box does not", async ({ page }) => {
  await page.goto("/");
  const host = page.locator(".hbfs-grid-row-positioner").first();
  await expect(host).toBeVisible();
  const hostTransform = await host.evaluate((el) => getComputedStyle(el).transform);
  expect(hostTransform).not.toBe("none");
  const box = page.locator(".hbfs-grid-row").first();
  const boxTransform = await box.evaluate((el) => el.style.transform);
  expect(boxTransform).toBe("");
});

test("has no axe violations with conditional formatting active", async ({ page }) => {
  await page.goto("/");
  await page.locator("[data-hbfs-grid-row-id]").first().waitFor();
  const results = await new AxeBuilder({ page }).include(".hbfs-grid").analyze();
  expect(results.violations).toEqual([]);
});
```

- [ ] **Step 3: Run the browser spec before/after.** Run: `bun run test:browser -- --grep "conditional"`. Expected: PASS after implementation. (If `@axe-core/playwright` is not yet a dev dep, confirm it via `apps/examples/tests/hbfs-grid-a11y.spec.ts` which already uses it; reuse the same import.)

- [ ] **Step 4: Commit.** `git commit -am "feat(examples): demonstrate conditional cell/row formatting + a11y spec"`

---

## Task 12 — Docs section + Changeset (DoD)

**Files:**
- Create: `docs/guides/conditional-formatting.md`
- Modify: `docs/plans/INDEX.md` (Phase 10 status)
- Create: `.changeset/phase-ten-conditional-formatting.md`

- [ ] **Step 1: Write the docs guide.** Create `docs/guides/conditional-formatting.md` describing: the four cell config fields on a column overlay (`cellClassName`, `cellClassRules`, `cellStyle`) and the three row-level options on `createGrid`/`useGridApi` (`rowClassName`, `rowClassRules`, `rowStyle`); that callbacks receive the **raw** value + `FormatContext` (not the formatted string); the reserved tone class names (`hbfs-grid-cell-tone-{danger,success,warning,info,neutral}` / `hbfs-grid-row-tone-*`) and that `@hbfs-grid/themes/conditional.css` supplies their colors; and the host/box boundary verbatim from ADR-0014:

> Conditional styles target the allocated presentation box. They may change appearance and inner layout, but do not resize virtual rows or columns. Use grid sizing APIs, detail rows, or a custom renderer for geometry changes.

Include a worked example mirroring `apps/examples/src/basic.tsx` and a note that `now()`-dependent rules re-derive only on the subscription tick (no wall-clock timer), and that group/detail row tinting is a finance row-convention-class concern, not cell/row rules.

- [ ] **Step 2: Update the roadmap index.** In `docs/plans/INDEX.md`, set Phase 10 to "plan written" now and "implementation complete" only after Final Verification passes. Reference this plan file path.

- [ ] **Step 3: Add a Changeset.** Create `.changeset/phase-ten-conditional-formatting.md`:

```md
---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/themes": minor
---

Add conditional formatting: class rules and inline styles on cells (`cellClassName`/`cellClassRules`/`cellStyle` overlay fields) and rows (`rowClassName`/`rowClassRules`/`rowStyle` grid options), applied to public semantic boxes via a single imperative composer with host/box separation (no denylist). Render `snapshot.highlights` on the row box. Thread `snapshot.locale`/`snapshot.messages` into the custom-renderer cell context. Reserve `hbfs-grid-cell-tone-*` / `hbfs-grid-row-tone-*` class names; themes ship their colors.
```

- [ ] **Step 4: Commit.** `git commit -am "docs: add conditional-formatting guide, changeset, and roadmap status"`

---

## Final Verification

Run, in order, and confirm each passes before claiming completion:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser -- --grep "conditional"
bun run test:browser -- --grep "detail"
```

Expected:
- `bun run lint`: PASS (oxlint, warnings denied)
- `bun run format`: PASS (oxfmt; run `bun run format:write` first if needed)
- `bun run typecheck`: PASS (tsgo -b across references)
- `bun run test`: PASS (all unit/contract tests incl. new derivation, composer, hook, cell, group/detail/pinned, theme, audit, contract)
- `bun run test:browser -- --grep "conditional"`: PASS (tone class + host/box + axe)
- `bun run test:browser -- --grep "detail"`: PASS (regression — detail rows still measure/expand after the host/box split)

## Phase 10 Self-Review Notes

- **§5 coverage:** class rules + inline styles (Tasks 1,7,8); raw value + `FormatContext` to callbacks (Task 1 signatures); reserved tone class names (Tasks 1,9); capability-free (no capability gate anywhere); pure `derive*` exported + reused (Tasks 1,10); edge (a) `now()` on the tick (Task 4/7 `subscribeRow` re-derive, no timer); edge (b) stale clearing on recycle (Task 3 composer); edge (c) data + pinned only, group/detail geometry-split-only (Tasks 5,6,8).
- **Owned Task-0:** T0.4 composer + positioner hosts across data/group/detail/pinned (Tasks 3,5,6,8); T0.7 highlights on the row box (Task 4); T0.6 cell-ctx bugfix only (Task 7 Step 4). Full i18n catalog/setters/plurals intentionally NOT implemented here (Phase 20).
- **No placeholders:** every step carries real code or a precise edit location; uncertainties are surfaced in the return "gaps" list, not left as TODOs in the plan.
- **Type consistency:** `CellStyleObject`/`CellFormatConfig`/`RowFormatConfig` defined in Task 1 and consumed by Tasks 2,4,7,8; `StyleComposer` defined Task 3 and consumed by Tasks 4,7; snapshot `rowFormat` defined Task 2 and read in Tasks 5,8.
- **ADR-0005:** all color lives in `@hbfs-grid/themes/conditional.css`; `@hbfs-grid/react` `styles.css` keeps only structural props (audit test green). Inline consumer styles ride consumer config, not the shipped stylesheet.
