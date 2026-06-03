# Phase 18 — Finance Helpers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. TDD discipline: write the failing test, run it and confirm the expected FAIL, write the minimal implementation, run to PASS, then commit with a Conventional Commit message.

**Goal:** Ship `@hbfs-grid/finance` — presentational `StatusCell` / `ConfidenceCell` / `DeltaCell` React components plus `defineStatusColumn` / `defineConfidenceColumn` / `defineDeltaColumn` factories that co-produce a matching `formatValue`, with defensive input handling and a `themes/finance.css` companion stylesheet.

**Architecture:** `@hbfs-grid/finance` is an optional battery (ADR-0001) that peer-depends on `@hbfs-grid/core` + `@hbfs-grid/react` and renders inside the existing `renderCell` slot (ADR-0009 cell display pipeline). Each factory returns a `ReactColumnOverlay<TRow>` carrying both a pure `formatValue` (so copy-TSV / ARIA / formatted-CSV never drift from what the badge shows) and a `renderCell` that mounts the matching component. Colors live only in `@hbfs-grid/themes` `finance.css` via the ADR-0010 tone tokens and a `--hbfs-grid-confidence-value` custom property; the components emit only structural class names and a `data-hbfs-grid-cell-finance-state` hook.

**Tech Stack:** TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), Bun workspace, Vitest + `happy-dom` + `@testing-library/react` for component tests, React 19, tsdown build, oxlint / oxfmt, Playwright + `@axe-core/playwright` in `apps/examples` for the a11y fixture, Changesets.

---

## Required Reading

- `docs/plans/2026-06-02-phases-10-22-design.md` — §3 (T0.4/T0.6/T0.7 contracts), §5 Phase 18, §8 glossary, §9 deferred.
- `docs/adr/0010-design-token-contract.md` — tone tokens (`--hbfs-grid-tone-*`), `:where()` zero-specificity convention.
- `docs/adr/0009-cell-display-pipeline-format-value-and-render-cell.md` — `formatValue` in core, `renderCell` in shell, render precedence, finance cells named as the consumers.
- `docs/adr/0007-v1-finance-readiness-and-deferred-features.md` — finance-ready scope, deferred features.
- `packages/core/src/grid/column-overlay.ts` — `ColumnOverlay<TRow>`, `FormatContext`, `NormalizedColumn<TRow>`.
- `packages/core/src/columns/column-def.ts` — `ColumnType`, `EnumColumnDef`, `ActionBase.tone` (closed 5-tone set: `danger | success | warning | info | neutral`).
- `packages/react/src/types/react-column-overlay.ts` — `ReactColumnOverlay<TRow>`, `CellRendererProps<TRow>`.
- `packages/react/src/types/hbfs-grid-props.ts` — `RenderContext<TRow>`, `MessageReader`.
- `packages/react/src/components/cell.tsx` — the `renderCell` slot mount path (wraps output in `.hbfs-grid-cell`).
- `packages/themes/src/light.css`, `packages/themes/src/tokens.css`, `packages/themes/src/theme-css.test.ts` — CSS conventions + the postcss-based CSS test harness.
- `tsdown.config.ts` (`copyPackageStyles`, the `testing` entry detection) and `vitest.config.ts` (per-package test projects + `workspaceAlias`).

## Prerequisites

- **Phase 10** complete: the `rowClassName`/`rowClassRules` composer and the public-box class/style path (T0.4) exist; finance's row-convention classes (`hbfs-grid-row-{break,matched,pending,escalated}`) compose through Phase 10's `rowClassName`/`rowClassRules` plumbing rather than re-implementing any composer.
- **T0.6 cell-ctx locale fix** complete: `packages/react/src/components/cell.tsx` threads `snapshot.locale` / `snapshot.messages` into the `RenderContext` for `renderCell` (no longer hardcoded `"en-US"` / `{}`). This phase **consumes** that fix (it does not implement it) so `ConfidenceCell`/`StatusCell` ARIA strings can be localized through `ctx.messages` if the consumer supplies a reader.

## Task-0 Ownership

- **Owns:** nothing foundational. This phase implements only its own package surface.
- **Consumes (do not re-implement):** Phase 10 `rowClassName`/`rowClassRules` + the T0.4 composer; the T0.6 cell-ctx locale fix in `cell.tsx`. Reference the existing `ReactColumnOverlay`/`CellRendererProps`/`RenderContext`/`FormatContext` types.

## Scope Commitments

- Three presentational components: `StatusCell`, `ConfidenceCell`, `DeltaCell`. Each is a plain function component taking `CellRendererProps<TRow>` plus a small per-component config bag.
- Three factories: `defineStatusColumn`, `defineConfidenceColumn`, `defineDeltaColumn`. Each returns a `ReactColumnOverlay<TRow>` whose `formatValue` and `renderCell` are produced together from one config so the badge text, copy-TSV string, ARIA label, and formatted-CSV output cannot drift.
- Closed 5-tone set, reusing `ActionBase`'s tone union (`danger | success | warning | info | neutral`); finance never invents a sixth tone.
- `DeltaCell`: positive → `success`, negative → `danger`, zero → `neutral`, with an `invert?: boolean` flag (swap success/danger) and a `tone?` override.
- `ConfidenceCell` binds its bar fill via the `--hbfs-grid-confidence-value` custom property, clamped to `[0,1]`.
- Defensive input handling baked into the pure helpers (so both `formatValue` and the component agree): unknown status, `null`/`undefined`, `-0` treated as `0` via `Object.is`, `NaN`, confidence clamp.
- `data-hbfs-grid-cell-finance-state` attribute on the finance content element as the styling/test hook.
- `@hbfs-grid/themes` ships `finance.css`: tone badge rules, the confidence-bar rule reading `--hbfs-grid-confidence-value`, the `hbfs-grid-row-{break,matched,pending,escalated}` convention classes, all under `:where(...)` zero-specificity selectors and tone tokens.
- Accessible by default: status/delta render visible text plus an `aria-label`; the confidence bar is `role="img"` with an `aria-label`; arrows are decorative (`aria-hidden`).

## Out of Scope (deferred, §9 / ADR-0007)

- Sparkline / trend micro-cell.
- Inline editing, fill handle, undo/redo.
- Any per-row tinting beyond the convention class names (consumers wire `rowClassName` themselves; finance only ships the class names + CSS).

## File Structure

`@hbfs-grid/finance` (`packages/finance`):

- Modify `packages/finance/package.json` — add `dependencies` (`@hbfs-grid/core`, `@hbfs-grid/react` workspace), `peerDependencies` (`react`, `react-dom`), build script via `HBFS_GRID_TSDOWN_PACKAGE`.
- Create `packages/finance/src/tones.ts` — closed tone union + `toneClassName` helper.
- Create `packages/finance/src/tones.test.ts`.
- Create `packages/finance/src/finance-values.ts` — pure defensive resolvers (`resolveStatus`, `resolveDelta`, `resolveConfidence`) shared by components + factories.
- Create `packages/finance/src/finance-values.test.ts`.
- Create `packages/finance/src/status-cell.tsx` + `packages/finance/src/status-cell.test.tsx`.
- Create `packages/finance/src/confidence-cell.tsx` + `packages/finance/src/confidence-cell.test.tsx`.
- Create `packages/finance/src/delta-cell.tsx` + `packages/finance/src/delta-cell.test.tsx`.
- Create `packages/finance/src/define-columns.ts` + `packages/finance/src/define-columns.test.tsx` — the three factories.
- Modify `packages/finance/src/index.ts` — public exports.
- Modify `packages/finance/README.md`.

`@hbfs-grid/themes` (`packages/themes`):

- Create `packages/themes/src/finance.css`.
- Create `packages/themes/src/finance-css.test.ts`.
- Modify `packages/themes/package.json` — add `./finance.css` export.

Workspace wiring:

- Modify `vitest.config.ts` — add a `finance` happy-dom test project + alias `@hbfs-grid/finance`.

Docs + examples + release:

- Modify `apps/examples/package.json` — add `@hbfs-grid/finance` workspace dep.
- Modify `apps/examples/src/basic.tsx` — register finance factories via `customRenderers`/column overlays + import `finance.css`.
- Create `apps/examples/tests/hbfs-grid-finance.spec.ts` — Playwright + axe.
- Create `apps/docs/src/content/finance-cells.md` — docs section.
- Modify `docs/plans/INDEX.md` — mark Phase 18 plan written.
- Create `.changeset/phase-eighteen-finance.md`.

---

## Task 1: Tone Contract Helper

Establish the closed tone union and the `hbfs-grid-cell-tone-*` class mapper, reusing the ADR-0010 tone set. This is the smallest leaf with no React dependency, so it lands first.

**Files:**

- Create: `packages/finance/src/tones.ts`
- Create: `packages/finance/src/tones.test.ts` (Test path)

- [ ] **Step 1: Write failing tone test**

Create `packages/finance/src/tones.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { FINANCE_TONES, type FinanceTone, toneClassName } from "./tones";

describe("finance tones", () => {
  it("exposes the closed five-tone set", () => {
    expect(FINANCE_TONES).toEqual(["danger", "success", "warning", "info", "neutral"]);
  });

  it("maps a tone to its hbfs-grid-cell-tone-* class", () => {
    const tones: FinanceTone[] = [...FINANCE_TONES];
    expect(tones.map(toneClassName)).toEqual([
      "hbfs-grid-cell-tone-danger",
      "hbfs-grid-cell-tone-success",
      "hbfs-grid-cell-tone-warning",
      "hbfs-grid-cell-tone-info",
      "hbfs-grid-cell-tone-neutral",
    ]);
  });
});
```

- [ ] **Step 2: Run the test and confirm FAIL**

Run: `bun run test -- packages/finance/src/tones.test.ts`

Expected: FAIL — `./tones` does not exist (module resolution error). (The `finance` vitest project is added in Task 2; until then this runs under the `node` project because `tones.test.ts` matches `packages/**/*.test.ts` and is not under `packages/react`.)

- [ ] **Step 3: Implement `tones.ts`**

Create `packages/finance/src/tones.ts`:

```ts
export const FINANCE_TONES = ["danger", "success", "warning", "info", "neutral"] as const;

export type FinanceTone = (typeof FINANCE_TONES)[number];

export const toneClassName = (tone: FinanceTone): `hbfs-grid-cell-tone-${FinanceTone}` =>
  `hbfs-grid-cell-tone-${tone}`;
```

- [ ] **Step 4: Run the test and confirm PASS**

Run: `bun run test -- packages/finance/src/tones.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```
git add packages/finance/src/tones.ts packages/finance/src/tones.test.ts
git commit -m "feat(finance): add closed tone contract helper"
```

---

## Task 2: Wire The Finance Test Project + Alias

`.test.tsx` files in `packages/finance` are matched by no existing vitest project, and `@hbfs-grid/finance` is not aliased. Add a `finance` happy-dom project and the alias so component/factory tests resolve and run with a DOM.

**Files:**

- Modify: `vitest.config.ts`
- Modify: `packages/finance/package.json`

- [ ] **Step 1: Add the `@hbfs-grid/finance` alias**

In `vitest.config.ts`, extend `workspaceAlias`:

```ts
const workspaceAlias = {
  "@hbfs-grid/core/testing": resolve("packages/core/src/testing/index.ts"),
  "@hbfs-grid/core": resolve("packages/core/src/index.ts"),
  "@hbfs-grid/react": resolve("packages/react/src/index.ts"),
  "@hbfs-grid/base-ui": resolve("packages/base-ui/src/index.ts"),
  "@hbfs-grid/finance": resolve("packages/finance/src/index.ts"),
};
```

- [ ] **Step 2: Add the `finance` test project**

Add this project to the `projects` array in `vitest.config.ts` (after the `base-ui` project):

```ts
{
  resolve: { alias: workspaceAlias },
  test: {
    name: "finance",
    environment: "happy-dom",
    include: ["packages/finance/**/*.test.ts", "packages/finance/**/*.test.tsx"],
  },
},
```

- [ ] **Step 3: Exclude finance from the node project**

So finance's `.test.ts` files (which import React component modules transitively) run only under the happy-dom `finance` project, update the `node` project `exclude`:

```ts
exclude: ["packages/react/**/*.test.ts", "packages/finance/**/*.test.ts"],
```

- [ ] **Step 4: Configure the finance package.json**

Replace `packages/finance/package.json` with:

```json
{
  "name": "@hbfs-grid/finance",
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
    }
  },
  "scripts": {
    "build": "cd ../.. && HBFS_GRID_TSDOWN_PACKAGE=finance bun run build:packages"
  },
  "dependencies": {
    "@hbfs-grid/core": "workspace:*",
    "@hbfs-grid/react": "workspace:*"
  },
  "peerDependencies": {
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  }
}
```

- [ ] **Step 5: Confirm the existing tone test still passes under the new project**

Run: `bun run test -- packages/finance/src/tones.test.ts`

Expected: PASS (now executed by the `finance` happy-dom project).

- [ ] **Step 6: Install workspace links + commit**

```
bun install
git add vitest.config.ts packages/finance/package.json bun.lock
git commit -m "chore(finance): wire finance vitest project and package deps"
```

---

## Task 3: Pure Defensive Value Resolvers

These pure resolvers are the single source of truth shared by both the components and the factory `formatValue`s, so display text and copy/ARIA/CSV can never drift. They encode every defensive rule from §5 Phase 18 edge cases.

**Files:**

- Create: `packages/finance/src/finance-values.ts`
- Create: `packages/finance/src/finance-values.test.ts` (Test path)

- [ ] **Step 1: Write failing resolver tests**

Create `packages/finance/src/finance-values.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { resolveConfidence, resolveDelta, resolveStatus } from "./finance-values";

describe("resolveStatus", () => {
  const values = {
    matched: { tone: "success", label: "Matched" },
    review: { tone: "warning", label: "Needs review" },
  } as const;

  it("resolves a known status to its tone and label", () => {
    expect(resolveStatus("matched", values)).toEqual({
      kind: "known",
      tone: "success",
      text: "Matched",
      ariaLabel: "Matched",
    });
  });

  it("treats null/undefined as empty + neutral with a no-value label", () => {
    expect(resolveStatus(null, values)).toEqual({
      kind: "empty",
      tone: "neutral",
      text: "",
      ariaLabel: "No value",
    });
    expect(resolveStatus(undefined, values)).toEqual({
      kind: "empty",
      tone: "neutral",
      text: "",
      ariaLabel: "No value",
    });
  });

  it("treats an unknown status as neutral with the raw value as text and label", () => {
    expect(resolveStatus("frozen", values)).toEqual({
      kind: "unknown",
      tone: "neutral",
      text: "frozen",
      ariaLabel: "frozen",
    });
  });
});

describe("resolveDelta", () => {
  it("maps positive to success up, negative to danger down, zero to neutral none", () => {
    expect(resolveDelta(5)).toMatchObject({ tone: "success", direction: "up", text: "5" });
    expect(resolveDelta(-5)).toMatchObject({ tone: "danger", direction: "down", text: "-5" });
    expect(resolveDelta(0)).toMatchObject({ tone: "neutral", direction: "none", text: "0" });
  });

  it("treats -0 as zero via Object.is, not value < 0", () => {
    expect(resolveDelta(-0)).toMatchObject({ tone: "neutral", direction: "none" });
  });

  it("treats NaN as neutral with no arrow and an empty text", () => {
    expect(resolveDelta(NaN)).toEqual({
      kind: "empty",
      tone: "neutral",
      direction: "none",
      text: "",
      ariaLabel: "No value",
    });
  });

  it("treats null/undefined as empty neutral none", () => {
    expect(resolveDelta(null)).toMatchObject({ kind: "empty", direction: "none", text: "" });
    expect(resolveDelta(undefined)).toMatchObject({ kind: "empty", direction: "none", text: "" });
  });

  it("inverts the success/danger mapping when invert is set", () => {
    expect(resolveDelta(5, { invert: true })).toMatchObject({ tone: "danger", direction: "up" });
    expect(resolveDelta(-5, { invert: true })).toMatchObject({ tone: "success", direction: "down" });
  });

  it("honours an explicit tone override without changing the arrow", () => {
    expect(resolveDelta(5, { tone: "info" })).toMatchObject({ tone: "info", direction: "up" });
  });
});

describe("resolveConfidence", () => {
  it("clamps to [0,1]", () => {
    expect(resolveConfidence(1.7)).toMatchObject({ value: 1, kind: "value" });
    expect(resolveConfidence(-0.3)).toMatchObject({ value: 0, kind: "value" });
    expect(resolveConfidence(0.42)).toMatchObject({ value: 0.42, kind: "value" });
  });

  it("formats the percent text and aria label for a value", () => {
    expect(resolveConfidence(0.42)).toMatchObject({ text: "42%", ariaLabel: "Confidence 42%" });
  });

  it("treats NaN/null/undefined as zero fill with an unknown-confidence label", () => {
    for (const input of [NaN, null, undefined]) {
      expect(resolveConfidence(input)).toEqual({
        kind: "unknown",
        value: 0,
        text: "",
        ariaLabel: "Unknown confidence",
      });
    }
  });
});
```

- [ ] **Step 2: Run the test and confirm FAIL**

Run: `bun run test -- packages/finance/src/finance-values.test.ts`

Expected: FAIL — `./finance-values` does not exist.

- [ ] **Step 3: Implement `finance-values.ts`**

Create `packages/finance/src/finance-values.ts`:

```ts
import type { FinanceTone } from "./tones";

export interface StatusValueConfig {
  tone: FinanceTone;
  label: string;
}

export type StatusValues = Readonly<Record<string, StatusValueConfig>>;

export interface ResolvedStatus {
  kind: "known" | "unknown" | "empty";
  tone: FinanceTone;
  text: string;
  ariaLabel: string;
}

export const resolveStatus = (value: unknown, values: StatusValues): ResolvedStatus => {
  if (value == null) {
    return { kind: "empty", tone: "neutral", text: "", ariaLabel: "No value" };
  }
  const key = String(value);
  const match = values[key];
  if (match) {
    return { kind: "known", tone: match.tone, text: match.label, ariaLabel: match.label };
  }
  return { kind: "unknown", tone: "neutral", text: key, ariaLabel: key };
};

export type DeltaDirection = "up" | "down" | "none";

export interface ResolveDeltaOptions {
  invert?: boolean;
  tone?: FinanceTone;
}

export interface ResolvedDelta {
  kind: "value" | "empty";
  tone: FinanceTone;
  direction: DeltaDirection;
  text: string;
  ariaLabel: string;
}

export const resolveDelta = (value: unknown, options: ResolveDeltaOptions = {}): ResolvedDelta => {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return { kind: "empty", tone: "neutral", direction: "none", text: "", ariaLabel: "No value" };
  }
  // Object.is(-0, 0) is false, so normalize -0 before sign checks.
  const normalized = Object.is(value, -0) ? 0 : value;
  let direction: DeltaDirection;
  let signTone: FinanceTone;
  if (normalized > 0) {
    direction = "up";
    signTone = options.invert === true ? "danger" : "success";
  } else if (normalized < 0) {
    direction = "down";
    signTone = options.invert === true ? "success" : "danger";
  } else {
    direction = "none";
    signTone = "neutral";
  }
  const tone = options.tone ?? signTone;
  const text = String(normalized);
  const ariaLabel =
    direction === "up"
      ? `Up ${text}`
      : direction === "down"
        ? `Down ${text}`
        : `No change ${text}`;
  return { kind: "value", tone, direction, text, ariaLabel };
};

export interface ResolvedConfidence {
  kind: "value" | "unknown";
  value: number;
  text: string;
  ariaLabel: string;
}

export const resolveConfidence = (value: unknown): ResolvedConfidence => {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return { kind: "unknown", value: 0, text: "", ariaLabel: "Unknown confidence" };
  }
  const clamped = Math.min(1, Math.max(0, value));
  const percent = Math.round(clamped * 100);
  return { kind: "value", value: clamped, text: `${percent}%`, ariaLabel: `Confidence ${percent}%` };
};
```

- [ ] **Step 4: Run the test and confirm PASS**

Run: `bun run test -- packages/finance/src/finance-values.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit**

```
git add packages/finance/src/finance-values.ts packages/finance/src/finance-values.test.ts
git commit -m "feat(finance): add defensive value resolvers for status, delta, confidence"
```

---

## Task 4: StatusCell Component

The presentational badge. It mounts inside the `renderCell` slot, which already wraps its output in a `.hbfs-grid-cell` div (see `cell.tsx`), so the component renders the inner badge element only.

**Files:**

- Create: `packages/finance/src/status-cell.tsx`
- Create: `packages/finance/src/status-cell.test.tsx` (Test path)

- [ ] **Step 1: Write failing component test**

Create `packages/finance/src/status-cell.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusCell } from "./status-cell";

const values = {
  matched: { tone: "success", label: "Matched" },
  review: { tone: "warning", label: "Needs review" },
} as const;

describe("StatusCell", () => {
  it("renders a known status with tone class, finance-state hook, and text", () => {
    render(<StatusCell value="matched" values={values} />);
    const badge = screen.getByText("Matched");
    expect(badge).toHaveClass("hbfs-grid-cell-finance", "hbfs-grid-cell-tone-success");
    expect(badge).toHaveAttribute("data-hbfs-grid-cell-finance-state", "matched");
    expect(badge).toHaveAttribute("aria-label", "Matched");
  });

  it("renders an unknown status as neutral with the raw value", () => {
    render(<StatusCell value="frozen" values={values} />);
    const badge = screen.getByLabelText("frozen");
    expect(badge).toHaveClass("hbfs-grid-cell-tone-neutral");
    expect(badge).toHaveAttribute("data-hbfs-grid-cell-finance-state", "unknown");
    expect(badge).toHaveTextContent("frozen");
  });

  it("renders null as an empty neutral badge with a no-value label", () => {
    render(<StatusCell value={null} values={values} />);
    const badge = screen.getByLabelText("No value");
    expect(badge).toHaveClass("hbfs-grid-cell-tone-neutral");
    expect(badge).toHaveAttribute("data-hbfs-grid-cell-finance-state", "empty");
    expect(badge).toHaveTextContent("");
  });
});
```

- [ ] **Step 2: Run the test and confirm FAIL**

Run: `bun run test -- packages/finance/src/status-cell.test.tsx`

Expected: FAIL — `./status-cell` does not exist.

- [ ] **Step 3: Implement `status-cell.tsx`**

Create `packages/finance/src/status-cell.tsx`:

```tsx
import { resolveStatus, type StatusValues } from "./finance-values";
import { toneClassName } from "./tones";

export interface StatusCellProps {
  value: unknown;
  values: StatusValues;
}

export const StatusCell = ({ value, values }: StatusCellProps) => {
  const resolved = resolveStatus(value, values);
  return (
    <span
      className={`hbfs-grid-cell-finance hbfs-grid-cell-finance-status ${toneClassName(resolved.tone)}`}
      data-hbfs-grid-cell-finance-state={resolved.kind}
      aria-label={resolved.ariaLabel}
    >
      {resolved.text}
    </span>
  );
};
```

- [ ] **Step 4: Run the test and confirm PASS**

Run: `bun run test -- packages/finance/src/status-cell.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

```
git add packages/finance/src/status-cell.tsx packages/finance/src/status-cell.test.tsx
git commit -m "feat(finance): add StatusCell badge component"
```

---

## Task 5: DeltaCell Component

**Files:**

- Create: `packages/finance/src/delta-cell.tsx`
- Create: `packages/finance/src/delta-cell.test.tsx` (Test path)

- [ ] **Step 1: Write failing component test**

Create `packages/finance/src/delta-cell.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DeltaCell } from "./delta-cell";

describe("DeltaCell", () => {
  it("renders a positive delta as success with an up arrow", () => {
    render(<DeltaCell value={12} />);
    const badge = screen.getByLabelText("Up 12");
    expect(badge).toHaveClass("hbfs-grid-cell-tone-success");
    expect(badge).toHaveAttribute("data-hbfs-grid-cell-finance-state", "up");
    expect(badge.querySelector("[aria-hidden='true']")).not.toBeNull();
    expect(badge).toHaveTextContent("12");
  });

  it("renders a negative delta as danger with a down arrow", () => {
    render(<DeltaCell value={-4} />);
    const badge = screen.getByLabelText("Down -4");
    expect(badge).toHaveClass("hbfs-grid-cell-tone-danger");
    expect(badge).toHaveAttribute("data-hbfs-grid-cell-finance-state", "down");
  });

  it("renders zero (and -0) as neutral with no arrow", () => {
    render(<DeltaCell value={-0} />);
    const badge = screen.getByLabelText("No change 0");
    expect(badge).toHaveClass("hbfs-grid-cell-tone-neutral");
    expect(badge).toHaveAttribute("data-hbfs-grid-cell-finance-state", "none");
    expect(badge.querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("renders NaN as an empty neutral badge with no arrow", () => {
    render(<DeltaCell value={NaN} />);
    const badge = screen.getByLabelText("No value");
    expect(badge).toHaveClass("hbfs-grid-cell-tone-neutral");
    expect(badge).toHaveAttribute("data-hbfs-grid-cell-finance-state", "empty");
    expect(badge.querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("inverts the tone mapping when invert is set", () => {
    render(<DeltaCell value={12} invert />);
    expect(screen.getByLabelText("Up 12")).toHaveClass("hbfs-grid-cell-tone-danger");
  });
});
```

- [ ] **Step 2: Run the test and confirm FAIL**

Run: `bun run test -- packages/finance/src/delta-cell.test.tsx`

Expected: FAIL — `./delta-cell` does not exist.

- [ ] **Step 3: Implement `delta-cell.tsx`**

Create `packages/finance/src/delta-cell.tsx`:

```tsx
import { resolveDelta } from "./finance-values";
import type { FinanceTone } from "./tones";
import { toneClassName } from "./tones";

export interface DeltaCellProps {
  value: unknown;
  invert?: boolean;
  tone?: FinanceTone;
  /** Override the visible text (e.g. a currency-formatted string); the arrow + tone still derive from the numeric value. */
  text?: string;
}

const ARROW: Record<"up" | "down", string> = { up: "▲", down: "▼" };

export const DeltaCell = ({ value, invert, tone, text }: DeltaCellProps) => {
  const resolved = resolveDelta(value, {
    ...(invert === undefined ? {} : { invert }),
    ...(tone === undefined ? {} : { tone }),
  });
  const display = text ?? resolved.text;
  return (
    <span
      className={`hbfs-grid-cell-finance hbfs-grid-cell-finance-delta ${toneClassName(resolved.tone)}`}
      data-hbfs-grid-cell-finance-state={resolved.direction === "none" && resolved.kind === "empty" ? "empty" : resolved.direction}
      aria-label={resolved.ariaLabel}
    >
      {resolved.direction === "up" || resolved.direction === "down" ? (
        <span className="hbfs-grid-cell-finance-arrow" aria-hidden="true">
          {ARROW[resolved.direction]}
        </span>
      ) : null}
      {display}
    </span>
  );
};
```

- [ ] **Step 4: Run the test and confirm PASS**

Run: `bun run test -- packages/finance/src/delta-cell.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

```
git add packages/finance/src/delta-cell.tsx packages/finance/src/delta-cell.test.tsx
git commit -m "feat(finance): add DeltaCell directional component"
```

---

## Task 6: ConfidenceCell Component

Binds the bar fill via the `--hbfs-grid-confidence-value` custom property and is an accessible `role="img"`.

**Files:**

- Create: `packages/finance/src/confidence-cell.tsx`
- Create: `packages/finance/src/confidence-cell.test.tsx` (Test path)

- [ ] **Step 1: Write failing component test**

Create `packages/finance/src/confidence-cell.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConfidenceCell } from "./confidence-cell";

describe("ConfidenceCell", () => {
  it("binds the clamped value to --hbfs-grid-confidence-value and labels the percent", () => {
    render(<ConfidenceCell value={0.42} />);
    const bar = screen.getByRole("img", { name: "Confidence 42%" });
    expect(bar.getAttribute("style")).toContain("--hbfs-grid-confidence-value: 0.42");
    expect(bar).toHaveAttribute("data-hbfs-grid-cell-finance-state", "value");
    expect(bar).toHaveTextContent("42%");
  });

  it("clamps an out-of-range value to [0,1]", () => {
    render(<ConfidenceCell value={1.7} />);
    const bar = screen.getByRole("img", { name: "Confidence 100%" });
    expect(bar.getAttribute("style")).toContain("--hbfs-grid-confidence-value: 1");
  });

  it("renders NaN/null as zero fill with an unknown-confidence label", () => {
    render(<ConfidenceCell value={null} />);
    const bar = screen.getByRole("img", { name: "Unknown confidence" });
    expect(bar.getAttribute("style")).toContain("--hbfs-grid-confidence-value: 0");
    expect(bar).toHaveAttribute("data-hbfs-grid-cell-finance-state", "unknown");
    expect(bar).toHaveTextContent("");
  });
});
```

- [ ] **Step 2: Run the test and confirm FAIL**

Run: `bun run test -- packages/finance/src/confidence-cell.test.tsx`

Expected: FAIL — `./confidence-cell` does not exist.

- [ ] **Step 3: Implement `confidence-cell.tsx`**

Create `packages/finance/src/confidence-cell.tsx`:

```tsx
import type { CSSProperties } from "react";
import { resolveConfidence } from "./finance-values";

export interface ConfidenceCellProps {
  value: unknown;
}

export const ConfidenceCell = ({ value }: ConfidenceCellProps) => {
  const resolved = resolveConfidence(value);
  const style = { "--hbfs-grid-confidence-value": resolved.value } as CSSProperties;
  return (
    <span
      className="hbfs-grid-cell-finance hbfs-grid-cell-finance-confidence"
      role="img"
      aria-label={resolved.ariaLabel}
      data-hbfs-grid-cell-finance-state={resolved.kind}
      style={style}
    >
      <span className="hbfs-grid-cell-finance-confidence-track" aria-hidden="true">
        <span className="hbfs-grid-cell-finance-confidence-fill" />
      </span>
      <span className="hbfs-grid-cell-finance-confidence-text">{resolved.text}</span>
    </span>
  );
};
```

- [ ] **Step 4: Run the test and confirm PASS**

Run: `bun run test -- packages/finance/src/confidence-cell.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

```
git add packages/finance/src/confidence-cell.tsx packages/finance/src/confidence-cell.test.tsx
git commit -m "feat(finance): add ConfidenceCell bar component"
```

---

## Task 7: Column Factories

Each factory returns a `ReactColumnOverlay<TRow>` carrying both a pure `formatValue` (driven by the same resolver as the component) and a `renderCell` mounting the component, so the badge text, copy-TSV, ARIA, and formatted-CSV cannot drift.

**Files:**

- Create: `packages/finance/src/define-columns.tsx` (uses JSX in `renderCell`, so the source is `.tsx`)
- Create: `packages/finance/src/define-columns.test.tsx` (Test path)

- [ ] **Step 1: Write failing factory test**

Create `packages/finance/src/define-columns.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import type { CellRendererProps, RenderContext } from "@hbfs-grid/react";
import type { NormalizedColumn } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import {
  defineConfidenceColumn,
  defineDeltaColumn,
  defineStatusColumn,
} from "./define-columns";

interface Row {
  status: string;
  delta: number;
  confidence: number;
}

const column = { kind: "view-only", id: "x", overlay: { id: "x" }, copyable: true } as NormalizedColumn<Row>;
const ctx = { locale: "en-US", messages: {} } as RenderContext<Row>;
const renderProps = (value: unknown): CellRendererProps<Row> => ({
  value,
  row: { status: "matched", delta: 1, confidence: 0.5 },
  rowId: "r1",
  column,
  ctx,
});

describe("defineStatusColumn", () => {
  const overlay = defineStatusColumn<Row>({
    id: "status",
    values: { matched: { tone: "success", label: "Matched" } },
  });

  it("co-produces a formatValue matching the badge text", () => {
    expect(overlay.id).toBe("status");
    expect(overlay.formatValue?.("matched", renderProps("matched").row, column, ctx)).toBe("Matched");
    expect(overlay.formatValue?.("frozen", renderProps("frozen").row, column, ctx)).toBe("frozen");
    expect(overlay.formatValue?.(null, renderProps(null).row, column, ctx)).toBe("");
  });

  it("renders the StatusCell through renderCell", () => {
    render(<>{overlay.renderCell?.(renderProps("matched"))}</>);
    expect(screen.getByText("Matched")).toHaveClass("hbfs-grid-cell-tone-success");
  });
});

describe("defineDeltaColumn", () => {
  const overlay = defineDeltaColumn<Row>({ id: "delta" });

  it("formatValue mirrors the resolved delta text", () => {
    expect(overlay.formatValue?.(5, renderProps(5).row, column, ctx)).toBe("5");
    expect(overlay.formatValue?.(-0, renderProps(-0).row, column, ctx)).toBe("0");
    expect(overlay.formatValue?.(NaN, renderProps(NaN).row, column, ctx)).toBe("");
  });

  it("renders the DeltaCell through renderCell", () => {
    render(<>{overlay.renderCell?.(renderProps(-4))}</>);
    expect(screen.getByLabelText("Down -4")).toHaveClass("hbfs-grid-cell-tone-danger");
  });
});

describe("defineConfidenceColumn", () => {
  const overlay = defineConfidenceColumn<Row>({ id: "confidence" });

  it("formatValue mirrors the resolved confidence percent", () => {
    expect(overlay.formatValue?.(0.42, renderProps(0.42).row, column, ctx)).toBe("42%");
    expect(overlay.formatValue?.(1.7, renderProps(1.7).row, column, ctx)).toBe("100%");
    expect(overlay.formatValue?.(null, renderProps(null).row, column, ctx)).toBe("");
  });

  it("renders the ConfidenceCell through renderCell", () => {
    render(<>{overlay.renderCell?.(renderProps(0.42))}</>);
    expect(screen.getByRole("img", { name: "Confidence 42%" })).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run the test and confirm FAIL**

Run: `bun run test -- packages/finance/src/define-columns.test.tsx`

Expected: FAIL — `./define-columns` does not exist.

- [ ] **Step 3: Implement `define-columns.tsx`**

Create `packages/finance/src/define-columns.tsx` (the module uses JSX in each `renderCell`, so the source file extension is `.tsx`; the extensionless `./define-columns` import in tests and `index.ts` resolves to it):

```ts
import type { ReactColumnOverlay } from "@hbfs-grid/react";
import { ConfidenceCell } from "./confidence-cell";
import { DeltaCell } from "./delta-cell";
import {
  resolveConfidence,
  resolveDelta,
  resolveStatus,
  type StatusValues,
} from "./finance-values";
import { StatusCell } from "./status-cell";
import type { FinanceTone } from "./tones";

export interface DefineStatusColumnConfig {
  id: string;
  values: StatusValues;
  header?: string;
}

export const defineStatusColumn = <TRow>(
  config: DefineStatusColumnConfig,
): ReactColumnOverlay<TRow> => ({
  id: config.id,
  ...(config.header === undefined ? {} : { header: config.header }),
  type: "custom",
  formatValue: (value) => resolveStatus(value, config.values).text,
  renderCell: ({ value }) => <StatusCell value={value} values={config.values} />,
});

export interface DefineDeltaColumnConfig {
  id: string;
  invert?: boolean;
  tone?: FinanceTone;
  header?: string;
}

export const defineDeltaColumn = <TRow>(
  config: DefineDeltaColumnConfig,
): ReactColumnOverlay<TRow> => {
  const options = {
    ...(config.invert === undefined ? {} : { invert: config.invert }),
    ...(config.tone === undefined ? {} : { tone: config.tone }),
  };
  return {
    id: config.id,
    ...(config.header === undefined ? {} : { header: config.header }),
    type: "custom",
    formatValue: (value) => resolveDelta(value, options).text,
    renderCell: ({ value }) => (
      <DeltaCell
        value={value}
        {...(config.invert === undefined ? {} : { invert: config.invert })}
        {...(config.tone === undefined ? {} : { tone: config.tone })}
      />
    ),
  };
};

export interface DefineConfidenceColumnConfig {
  id: string;
  header?: string;
}

export const defineConfidenceColumn = <TRow>(
  config: DefineConfidenceColumnConfig,
): ReactColumnOverlay<TRow> => ({
  id: config.id,
  ...(config.header === undefined ? {} : { header: config.header }),
  type: "custom",
  formatValue: (value) => resolveConfidence(value).text,
  renderCell: ({ value }) => <ConfidenceCell value={value} />,
});
```

- [ ] **Step 4: Run the test and confirm PASS**

Run: `bun run test -- packages/finance/src/define-columns.test.tsx`

Expected: PASS.

- [ ] **Step 5: Commit**

```
git add packages/finance/src/define-columns.tsx packages/finance/src/define-columns.test.tsx
git commit -m "feat(finance): add column factories co-producing formatValue and renderCell"
```

---

## Task 8: Public Exports

**Files:**

- Modify: `packages/finance/src/index.ts`
- Create: `packages/finance/src/index.test.ts` (Test path)

- [ ] **Step 1: Write failing export test**

Create `packages/finance/src/index.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import * as finance from "./index";

describe("@hbfs-grid/finance entrypoint", () => {
  it("exports the components and factories", () => {
    expect(typeof finance.StatusCell).toBe("function");
    expect(typeof finance.ConfidenceCell).toBe("function");
    expect(typeof finance.DeltaCell).toBe("function");
    expect(typeof finance.defineStatusColumn).toBe("function");
    expect(typeof finance.defineConfidenceColumn).toBe("function");
    expect(typeof finance.defineDeltaColumn).toBe("function");
    expect(finance.FINANCE_TONES).toEqual(["danger", "success", "warning", "info", "neutral"]);
  });
});
```

- [ ] **Step 2: Run the test and confirm FAIL**

Run: `bun run test -- packages/finance/src/index.test.ts`

Expected: FAIL — `index.ts` is `export {};` so the named exports are undefined.

- [ ] **Step 3: Implement `index.ts`**

Replace `packages/finance/src/index.ts`:

```ts
export { StatusCell } from "./status-cell";
export type { StatusCellProps } from "./status-cell";
export { ConfidenceCell } from "./confidence-cell";
export type { ConfidenceCellProps } from "./confidence-cell";
export { DeltaCell } from "./delta-cell";
export type { DeltaCellProps } from "./delta-cell";
export {
  defineConfidenceColumn,
  defineDeltaColumn,
  defineStatusColumn,
} from "./define-columns";
export type {
  DefineConfidenceColumnConfig,
  DefineDeltaColumnConfig,
  DefineStatusColumnConfig,
} from "./define-columns";
export {
  resolveConfidence,
  resolveDelta,
  resolveStatus,
} from "./finance-values";
export type {
  DeltaDirection,
  ResolveDeltaOptions,
  ResolvedConfidence,
  ResolvedDelta,
  ResolvedStatus,
  StatusValueConfig,
  StatusValues,
} from "./finance-values";
export { FINANCE_TONES, toneClassName } from "./tones";
export type { FinanceTone } from "./tones";
```

- [ ] **Step 4: Run the test and confirm PASS**

Run: `bun run test -- packages/finance/src/index.test.ts`

Expected: PASS.

- [ ] **Step 5: Typecheck the new package**

Run: `bun run typecheck`

Expected: PASS. (`tsgo -b` builds project references; finance's `tsconfig.json` already extends the base and includes `src`.)

- [ ] **Step 6: Commit**

```
git add packages/finance/src/index.ts packages/finance/src/index.test.ts
git commit -m "feat(finance): expose public package surface"
```

---

## Task 9: Themes — finance.css

Ship the colors and the row-convention classes in `@hbfs-grid/themes`, under `:where()` zero-specificity selectors, reusing the ADR-0010 tone tokens. A postcss-based test asserts the structural contract (matching the existing `theme-css.test.ts` harness).

**Files:**

- Create: `packages/themes/src/finance.css`
- Create: `packages/themes/src/finance-css.test.ts` (Test path)
- Modify: `packages/themes/package.json`

- [ ] **Step 1: Write failing CSS contract test**

Create `packages/themes/src/finance-css.test.ts`:

```ts
/// <reference types="node" />

import { readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("finance.css", import.meta.url), "utf8");

const selectors = (): string[] => {
  const found: string[] = [];
  postcss.parse(css).walkRules((rule) => found.push(rule.selector));
  return found;
};

describe("@hbfs-grid/themes finance.css", () => {
  it("uses only zero-specificity :where() selectors", () => {
    for (const selector of selectors()) {
      expect(selector.startsWith(":where(")).toBe(true);
    }
  });

  it("defines a tone badge rule for every finance tone", () => {
    for (const tone of ["danger", "success", "warning", "info", "neutral"]) {
      expect(css).toContain(`.hbfs-grid-cell-tone-${tone}`);
      expect(css).toContain(`var(--hbfs-grid-tone-${tone}-bg)`);
      expect(css).toContain(`var(--hbfs-grid-tone-${tone}-fg)`);
    }
  });

  it("binds the confidence fill to --hbfs-grid-confidence-value", () => {
    expect(css).toContain("--hbfs-grid-confidence-value");
    expect(css).toContain(".hbfs-grid-cell-finance-confidence-fill");
  });

  it("defines the four row-convention classes", () => {
    for (const state of ["break", "matched", "pending", "escalated"]) {
      expect(css).toContain(`.hbfs-grid-row-${state}`);
    }
  });
});
```

- [ ] **Step 2: Run the test and confirm FAIL**

Run: `bun run test -- packages/themes/src/finance-css.test.ts`

Expected: FAIL — `finance.css` does not exist (file read error).

- [ ] **Step 3: Implement `finance.css`**

Create `packages/themes/src/finance.css`:

```css
:where(.hbfs-grid-cell-finance) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-inline-size: 100%;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: 4px;
  font-size: var(--hbfs-grid-font-size);
  line-height: 1.2;
}

:where(.hbfs-grid-cell-finance-status),
:where(.hbfs-grid-cell-finance-delta) {
  padding-block: 1px;
  padding-inline: 6px;
}

:where(.hbfs-grid-cell-tone-danger) {
  background: var(--hbfs-grid-tone-danger-bg);
  color: var(--hbfs-grid-tone-danger-fg);
  border: 1px solid var(--hbfs-grid-tone-danger-border);
}

:where(.hbfs-grid-cell-tone-success) {
  background: var(--hbfs-grid-tone-success-bg);
  color: var(--hbfs-grid-tone-success-fg);
  border: 1px solid var(--hbfs-grid-tone-success-border);
}

:where(.hbfs-grid-cell-tone-warning) {
  background: var(--hbfs-grid-tone-warning-bg);
  color: var(--hbfs-grid-tone-warning-fg);
  border: 1px solid var(--hbfs-grid-tone-warning-border);
}

:where(.hbfs-grid-cell-tone-info) {
  background: var(--hbfs-grid-tone-info-bg);
  color: var(--hbfs-grid-tone-info-fg);
  border: 1px solid var(--hbfs-grid-tone-info-border);
}

:where(.hbfs-grid-cell-tone-neutral) {
  background: var(--hbfs-grid-tone-neutral-bg);
  color: var(--hbfs-grid-tone-neutral-fg);
  border: 1px solid var(--hbfs-grid-tone-neutral-border);
}

:where(.hbfs-grid-cell-finance-arrow) {
  font-size: 0.85em;
  line-height: 1;
}

:where(.hbfs-grid-cell-finance-confidence) {
  gap: 6px;
}

:where(.hbfs-grid-cell-finance-confidence-track) {
  position: relative;
  flex: 1 1 auto;
  block-size: 6px;
  min-inline-size: 32px;
  border-radius: 3px;
  background: var(--hbfs-grid-tone-neutral-bg);
  overflow: hidden;
}

:where(.hbfs-grid-cell-finance-confidence-fill) {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  inline-size: calc(clamp(0, var(--hbfs-grid-confidence-value, 0), 1) * 100%);
  background: var(--hbfs-grid-color-accent);
}

:where(.hbfs-grid-cell-finance-confidence-text) {
  flex: 0 0 auto;
  color: var(--hbfs-grid-color-muted);
  font-variant-numeric: var(--hbfs-grid-numeric-font-variant);
}

:where(.hbfs-grid-row-break) {
  background: var(--hbfs-grid-tone-danger-bg);
}

:where(.hbfs-grid-row-matched) {
  background: var(--hbfs-grid-tone-success-bg);
}

:where(.hbfs-grid-row-pending) {
  background: var(--hbfs-grid-tone-warning-bg);
}

:where(.hbfs-grid-row-escalated) {
  background: var(--hbfs-grid-tone-info-bg);
}
```

- [ ] **Step 4: Add the export to `package.json`**

In `packages/themes/package.json`, add to `exports` (after the `print.css` entry):

```json
"./finance.css": "./dist/finance.css"
```

(The `tsdown.config.ts` `copyPackageStyles("themes")` afterBuild step already copies every `*.css` in `packages/themes/src` to `dist`, so `finance.css` ships automatically.)

- [ ] **Step 5: Run the test and confirm PASS**

Run: `bun run test -- packages/themes/src/finance-css.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit**

```
git add packages/themes/src/finance.css packages/themes/src/finance-css.test.ts packages/themes/package.json
git commit -m "feat(themes): add finance.css tone badges, confidence bar, and row-convention classes"
```

---

## Task 10: Update the STRUCTURAL-CSS-ALLOWLIST note

`finance.css` lives in `@hbfs-grid/themes` (colors are allowed there), but the finance class-name contract should be documented next to the allowlist so the structural-CSS audit context stays accurate. The finance class names are emitted only by `@hbfs-grid/finance`/consumer config, never by `packages/react/src/styles.css`, so no audit-rule change is needed — only a documentation note.

**Files:**

- Modify: `docs/STRUCTURAL-CSS-ALLOWLIST.md`

- [ ] **Step 1: Append a finance class-name note**

Add at the end of `docs/STRUCTURAL-CSS-ALLOWLIST.md`:

```md
## Finance class-name contract (Phase 18)

`@hbfs-grid/finance` emits structural-only class names on its cell content:
`hbfs-grid-cell-finance`, `hbfs-grid-cell-finance-status`, `hbfs-grid-cell-finance-delta`,
`hbfs-grid-cell-finance-confidence` (+ `-track` / `-fill` / `-text`),
`hbfs-grid-cell-finance-arrow`, and `hbfs-grid-cell-tone-{danger,success,warning,info,neutral}`,
plus a `data-hbfs-grid-cell-finance-state` hook. The row-convention classes
`hbfs-grid-row-{break,matched,pending,escalated}` are wired by consumers through
`rowClassName`/`rowClassRules` (Phase 10). All colors for these live in
`@hbfs-grid/themes/finance.css` under `:where(...)` zero-specificity selectors;
`packages/react/src/styles.css` never references them, so the structural audit
rules are unchanged.
```

- [ ] **Step 2: Commit**

```
git add docs/STRUCTURAL-CSS-ALLOWLIST.md
git commit -m "docs: note finance class-name contract in structural CSS allowlist"
```

---

## Task 11: Example Wiring (apps/examples)

Register the finance factories on the existing example grid and import `finance.css`, doubling as the Playwright fixture.

**Files:**

- Modify: `apps/examples/package.json`
- Modify: `apps/examples/src/basic.tsx`

- [ ] **Step 1: Add the workspace dependency**

In `apps/examples/package.json` `dependencies`, add:

```json
"@hbfs-grid/finance": "workspace:*",
```

Then run `bun install`.

- [ ] **Step 2: Import finance + its stylesheet in `basic.tsx`**

After the existing `@hbfs-grid/themes/print.css` import in `apps/examples/src/basic.tsx`, add:

```tsx
import "@hbfs-grid/themes/finance.css";
import {
  defineConfidenceColumn,
  defineDeltaColumn,
  defineStatusColumn,
} from "@hbfs-grid/finance";
```

- [ ] **Step 3: Add finance overlay columns**

The example `Row` already has `status: "ok" | "review" | "hold"` and `score: number`. Add a `confidence` source by reusing `score` scaled to `[0,1]` via a `valueGetter`. Add these finance column overlays passed to `<HBFSGrid>` through the `customRenderers`-equivalent column overlay path. Because the example currently passes raw `ColumnDef[]` to the adapter and uses controlled `api`, surface the finance cells via per-column `ReactColumnOverlay` overlays on the `<HBFSGrid>` `customRenderers` is not the right seam (those are subtype components). Instead pass them as column overlays.

Define the overlays above `BasicExample`:

```tsx
const financeStatusColumn = defineStatusColumn<Row>({
  id: "status",
  values: {
    ok: { tone: "success", label: "Matched" },
    review: { tone: "warning", label: "Needs review" },
    hold: { tone: "danger", label: "On hold" },
  },
});

const financeScoreDeltaColumn = defineDeltaColumn<Row>({ id: "score" });

const financeConfidenceColumn = defineConfidenceColumn<Row>({ id: "confidenceCol" });
```

Add a `confidenceCol` view-only column to the `columns` array (it derives from `score`):

```tsx
{
  id: "confidenceCol",
  type: "custom",
  header: "Confidence",
  width: 180,
  valueGetter: (row: Row) => row.score / 100,
},
```

Then wire the overlays onto `<HBFSGrid>`. The example uses the controlled `api` form (`useGridApi`), so attach the finance overlays through the inline column overlay seam by switching the example to pass `columns` to `useGridApi` with `ReactColumnOverlay` entries merged. Concretely, build the overlay array and pass it to the `<HBFSGrid>` via the `customRenderers`/overlay mechanism the example already exposes for `renderColumnHeaderControls`.

Because the precise overlay-attachment seam on the controlled `<HBFSGrid api={...}>` path depends on Phase 10's final overlay-merge wiring, the agent records the chosen attachment in this step (see Gaps). The minimum verifiable wiring is: pass `financeStatusColumn`, `financeScoreDeltaColumn`, and `financeConfidenceColumn` as `ReactColumnOverlay<Row>` entries on the grid so that the `status`, `score`, and `confidenceCol` columns render the finance cells.

- [ ] **Step 4: Verify the example builds**

Run: `bun --filter ./apps/examples build`

Expected: PASS (Vite build succeeds; finance imports resolve).

- [ ] **Step 5: Commit**

```
git add apps/examples/package.json apps/examples/src/basic.tsx bun.lock
git commit -m "feat(examples): render finance status, delta, and confidence cells"
```

---

## Task 12: Playwright + axe Fixture

**Files:**

- Create: `apps/examples/tests/hbfs-grid-finance.spec.ts` (Test path)

- [ ] **Step 1: Write the browser test**

Create `apps/examples/tests/hbfs-grid-finance.spec.ts`:

```ts
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("renders accessible finance status, delta, and confidence cells", async ({ page }) => {
  await page.goto("/");

  const statusBadge = page.locator("[data-hbfs-grid-cell-finance-state]").first();
  await expect(statusBadge).toBeVisible();

  const confidence = page.getByRole("img", { name: /Confidence \d+%/ }).first();
  await expect(confidence).toBeVisible();

  const results = await new AxeBuilder({ page })
    .include(".hbfs-grid")
    .analyze();
  expect(results.violations).toEqual([]);
});
```

- [ ] **Step 2: Run before full wiring and confirm FAIL**

Run: `bun run test:browser -- --grep finance`

Expected before wiring is complete: FAIL (no `[data-hbfs-grid-cell-finance-state]` / confidence `img` rendered). After Task 11 wiring it should be reachable.

- [ ] **Step 3: Run after wiring and confirm PASS**

Run: `bun run test:browser -- --grep finance`

Expected: PASS — finance cells render and axe reports zero violations.

- [ ] **Step 4: Commit**

```
git add apps/examples/tests/hbfs-grid-finance.spec.ts
git commit -m "test(examples): add finance cell Playwright and axe coverage"
```

---

## Task 13: Docs Section

**Files:**

- Create: `apps/docs/src/content/finance-cells.md`
- Modify: `packages/finance/README.md`

- [ ] **Step 1: Write the docs page**

Create `apps/docs/src/content/finance-cells.md`:

```md
# Finance cells

`@hbfs-grid/finance` is an optional battery of presentational cell helpers for
finance views. It peer-depends on `@hbfs-grid/core` and `@hbfs-grid/react` and
renders inside the existing `renderCell` slot — the grid stays headless without it.

## Components

- `StatusCell` — a tone badge driven by a closed status map.
- `DeltaCell` — a signed value with a direction arrow (positive → success,
  negative → danger, zero → neutral; `invert` swaps success/danger).
- `ConfidenceCell` — a `[0,1]` confidence bar bound through the
  `--hbfs-grid-confidence-value` custom property.

## Factories

`defineStatusColumn`, `defineDeltaColumn`, and `defineConfidenceColumn` each
return a column overlay carrying both a pure `formatValue` and the matching
`renderCell`. Because both come from one config, the badge text, copy-as-TSV
string, ARIA label, and formatted CSV output never drift.

```ts
import { defineStatusColumn } from "@hbfs-grid/finance";
import "@hbfs-grid/themes/finance.css";

const statusColumn = defineStatusColumn({
  id: "status",
  values: {
    matched: { tone: "success", label: "Matched" },
    review: { tone: "warning", label: "Needs review" },
    break: { tone: "danger", label: "Break" },
  },
});
```

## Defensive inputs

- Unknown status → neutral tone, raw value as text + `aria-label`.
- `null` / `undefined` → empty text, neutral, no arrow/bar, "No value" label.
- Delta `-0` is treated as `0` (via `Object.is`) → neutral, no arrow.
- Delta `NaN` → neutral, no arrow.
- Confidence clamps `--hbfs-grid-confidence-value` to `[0,1]`; `NaN` / `null` →
  0 fill with an "Unknown confidence" label.

## Styling

All colors live in `@hbfs-grid/themes/finance.css` under `:where(...)` selectors using
the ADR-0010 tone tokens. The components emit only structural class names and a
`data-hbfs-grid-cell-finance-state` hook, plus the row-convention class names
`hbfs-grid-row-{break,matched,pending,escalated}` which you wire via `rowClassName`.
```

- [ ] **Step 2: Update the package README**

Replace `packages/finance/README.md`:

```md
# @hbfs-grid/finance

Presentational account cell helpers for [`hbfs-grid`](https://github.com/).

- `StatusCell`, `DeltaCell`, `ConfidenceCell` components.
- `defineStatusColumn`, `defineDeltaColumn`, `defineConfidenceColumn` column
  factories that co-produce a matching `formatValue` (so copy-TSV, ARIA, and CSV
  never drift from the badge text).
- Colors ship in `@hbfs-grid/themes/finance.css`; this package emits structural class
  names and a `data-hbfs-grid-cell-finance-state` hook only.

Peer-depends on `react` and `react-dom`; depends on `@hbfs-grid/core` and
`@hbfs-grid/react`. Pair with `@hbfs-grid/themes/finance.css` for the default look.
```

- [ ] **Step 3: Commit**

```
git add apps/docs/src/content/finance-cells.md packages/finance/README.md
git commit -m "docs(finance): add finance cells docs section and package README"
```

---

## Task 14: Message-Key Registration Check + Changeset + INDEX

The standard per-phase DoD. This phase introduces **no new core message keys** (finance ARIA strings are component-local defaults, not `HBFSGridMessageKey` entries; the consumer may localize them via `ctx.messages` supplied through T0.6). Record that explicitly, then add the Changeset and mark the INDEX.

**Files:**

- Create: `.changeset/phase-eighteen-finance.md`
- Modify: `docs/plans/INDEX.md`

- [ ] **Step 1: Confirm no new core message keys are needed**

Finance components carry their own English fallbacks (`"No value"`, `"Confidence {n}%"`, `"Up {n}"`, etc.). They are presentation defaults inside `@hbfs-grid/finance`, not part of the core `defaultMessages` catalog (T0.6), so no `HBFSGridMessageKey` addition is required. No action beyond this confirmation. (If a later iteration routes finance strings through `ctx.messages`, those keys would be registered in core's `defaultMessages` at that time.)

- [ ] **Step 2: Add the Changeset**

Create `.changeset/phase-eighteen-finance.md`:

```md
---
"@hbfs-grid/finance": minor
"@hbfs-grid/themes": minor
---

Add the `@hbfs-grid/finance` battery: `StatusCell` / `ConfidenceCell` / `DeltaCell` components and `defineStatusColumn` / `defineConfidenceColumn` / `defineDeltaColumn` factories that co-produce a matching `formatValue`, with defensive input handling, and a `@hbfs-grid/themes/finance.css` companion (tone badges, confidence bar, row-convention classes).
```

- [ ] **Step 3: Mark Phase 18 plan written in INDEX**

In `docs/plans/INDEX.md` status table, change the Phase 18 row "Plan written" cell from `- [ ]` to `- [x]`:

```md
| 18 | Finance helpers | - [x] | - [ ] |
```

- [ ] **Step 4: Commit**

```
git add .changeset/phase-eighteen-finance.md docs/plans/INDEX.md
git commit -m "chore(finance): add changeset and mark phase 18 plan written"
```

---

## Final Verification

Run, in order, and confirm each passes:

```bash
bun run lint
bun run format
bun run typecheck
bun run test
bun run test:browser -- --grep finance
```

Expected:

- `bun run lint`: PASS (oxlint, warnings denied).
- `bun run format`: PASS (oxfmt check; run `bun run format:write` first if needed).
- `bun run typecheck`: PASS (`tsgo -b`; finance project references build).
- `bun run test`: PASS (all finance unit + theme CSS contract tests, plus the rest of the suite).
- `bun run test:browser -- --grep finance`: PASS (finance cells render; axe reports zero violations).

## Self-Review Notes

- No grid-state version change and no new core message keys: finance is purely additive presentation in a new optional package + a themes stylesheet.
- Components and factory `formatValue`s share the same pure resolvers (`resolveStatus`/`resolveDelta`/`resolveConfidence`), so badge text, copy-TSV, ARIA, and formatted CSV cannot drift (the §5 anti-drift requirement).
- The closed 5-tone set reuses the ADR-0010 / `ActionBase` tone union; finance never invents a sixth tone.
- All finance colors are in `@hbfs-grid/themes/finance.css` under `:where(...)`; the components emit only structural classes + `data-hbfs-grid-cell-finance-state` (ADR-0005 / ADR-0010 split honored).
- Every §5 Phase 18 edge case has an explicit test (unknown status, null/undefined, `-0` via `Object.is`, `NaN`, confidence clamp + unknown).
