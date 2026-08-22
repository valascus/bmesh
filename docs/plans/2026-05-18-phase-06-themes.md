# Phase 6 — Themes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship scoped, token-driven visual themes for `bmesh` while keeping `@bmesh/react` structurally neutral.

**Architecture:** `@bmesh/themes` is a CSS-first package with a no-op TypeScript entrypoint and CSS subpath exports. Theme and density styles use zero-specificity `:where([data-bmesh-theme="..."])` and `:where([data-bmesh-density="..."])` selectors so a theme can be applied to `<html>`, an app region, or one grid wrapper. `@bmesh/react` only adds stable semantic data markers and keeps visual styling out of its structural CSS.

**Tech Stack:** CSS custom properties, TypeScript strict mode, tsdown package builds, Vitest with PostCSS for structural CSS audit, Playwright screenshots for visual regression.

---

## Required Reading

- `CONTEXT.md`
- `docs/adr/0005-structural-css-with-separate-themes-package.md`
- `docs/adr/0007-v1-finance-readiness-and-deferred-features.md`
- `docs/plans/2026-05-15-phase-03-react-shell-base-rendering.md`
- `docs/plans/2026-05-16-phase-05-column-ui-base-ui.md`
- `packages/react/src/styles.css`
- `packages/react/src/components/cell.tsx`
- `packages/react/src/components/header-cell.tsx`
- `tsdown.config.ts`

## File Structure

Theme package:

- Keep: `packages/themes/src/index.ts`
- Create: `packages/themes/src/tokens.css`
- Create: `packages/themes/src/light.css`
- Create: `packages/themes/src/dark.css`
- Create: `packages/themes/src/density-compact.css`
- Create: `packages/themes/src/density-comfortable.css`
- Create: `packages/themes/src/print.css`
- Modify: `packages/themes/package.json`
- Modify: `packages/themes/README.md`

React shell:

- Modify: `packages/react/src/components/cell.tsx`
- Modify: `packages/react/src/components/header-cell.tsx`
- Modify: `packages/react/src/components/header-cell.test.tsx`
- Modify: `packages/react/src/components/cell.test.tsx`
- Create: `packages/react/src/styles.css.audit.test.ts`
- Create: `docs/STRUCTURAL-CSS-ALLOWLIST.md`

Workspace and docs:

- Modify: `package.json`
- Modify: `bun.lock`
- Modify: `tsdown.config.ts`
- Create: `docs/adr/0010-design-token-contract.md`
- Modify: `apps/examples/package.json`
- Modify: `apps/examples/src/basic.tsx`
- Create: `apps/examples/tests/bmesh-themes.spec.ts`
- Create: `apps/examples/tests/visual/.gitkeep`

## Design Rules

- `@bmesh/themes/src/index.ts` remains:

```ts
export {};
```

- CSS consumers import subpaths:

```ts
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "@bmesh/themes/dark.css";
import "@bmesh/themes/density-compact.css";
import "@bmesh/themes/density-comfortable.css";
import "@bmesh/themes/print.css";
```

- Theme selectors use one convention only:

```css
:where([data-bmesh-theme="light"]) {
  --bmesh-color-surface: #ffffff;
}

:where([data-bmesh-theme="light"] .bmesh) {
  background: var(--bmesh-color-surface);
}

:where([data-bmesh-density="compact"]) {
  --bmesh-row-height: 28px;
}
```

- Do not ship `.bmesh-theme-light`, `.bmesh-theme-dark`, or `:root[data-bmesh-theme="..."]` selector variants.
- Theme and density attributes are inheritable scoping boundaries. They may be placed on `<html>`, an app wrapper, or the direct grid wrapper.
- All selectors shipped by `@bmesh/themes` must be wrapped in `:where(...)` unless they are `@media` or `@page`.
- `tokens.css` contains custom-property defaults plus theme-agnostic baseline rules needed by unthemed and custom themes: numeric typography, row sizing, cell padding, header-label clipping, and focus outline.
- `tokens.css` declares defaults on `:where(:root)`, not `.bmesh`, so theme values declared on an ancestor such as `[data-bmesh-theme="dark"]` inherit into each grid without being shadowed by local defaults.
- Type-driven typography is theme-agnostic. Numeric/currency tabular numbers and end alignment apply with selectors such as `:where([data-bmesh-column-type="number"])`, not theme-scoped selectors, so unthemed, light, dark, and custom themes share the same readable numeric baseline.
- `light.css` and `dark.css` both define token values and apply theme-specific paint rules.
- Density files layer on top of a theme and override only size/spacing/typography tokens.
- Absence of `data-bmesh-density` is the normal/default density. There is no `density-normal.css` file by design.
- `print.css` is scoped to currently rendered rows only. Full-dataset devirtualized print is deferred to Phase 15.
- Numeric and type-driven styling use `data-bmesh-column-type` markers on both header cells and data cells.
- `@bmesh/react/src/styles.css` remains structural. Visual CSS belongs in `@bmesh/themes`.

## Token Contract

Create `docs/adr/0010-design-token-contract.md` with these stable token groups:

```md
# Design token contract

`@bmesh/themes` exposes CSS custom properties as the public theming contract. Token names are stable from v1 onward and may only change additively. The concrete colors in bundled themes are examples, not public API.

## Selector convention

Theme and density CSS uses zero-specificity scoped selectors:

- `:where([data-bmesh-theme="light"])`
- `:where([data-bmesh-theme="dark"])`
- `:where([data-bmesh-density="compact"])`
- `:where([data-bmesh-density="comfortable"])`

The attributes can be placed on `<html>`, an app container, or a single grid wrapper.

## Stable tokens

- `--bmesh-color-surface`
- `--bmesh-color-surface-raised`
- `--bmesh-color-border`
- `--bmesh-color-text`
- `--bmesh-color-muted`
- `--bmesh-color-accent`
- `--bmesh-tone-danger-bg`
- `--bmesh-tone-danger-fg`
- `--bmesh-tone-danger-border`
- `--bmesh-tone-success-bg`
- `--bmesh-tone-success-fg`
- `--bmesh-tone-success-border`
- `--bmesh-tone-warning-bg`
- `--bmesh-tone-warning-fg`
- `--bmesh-tone-warning-border`
- `--bmesh-tone-info-bg`
- `--bmesh-tone-info-fg`
- `--bmesh-tone-info-border`
- `--bmesh-tone-neutral-bg`
- `--bmesh-tone-neutral-fg`
- `--bmesh-tone-neutral-border`
- `--bmesh-row-height`
- `--bmesh-row-padding-block`
- `--bmesh-row-hover-bg`
- `--bmesh-row-selected-bg`
- `--bmesh-row-border-color`
- `--bmesh-cell-padding-inline`
- `--bmesh-cell-focus-outline-color`
- `--bmesh-cell-focus-outline-width`
- `--bmesh-cell-focus-outline-offset`
- `--bmesh-header-bg`
- `--bmesh-header-fg`
- `--bmesh-header-border-block-end`
- `--bmesh-header-resize-handle-color`
- `--bmesh-font-family`
- `--bmesh-font-size`
- `--bmesh-font-size-compact`
- `--bmesh-font-size-comfortable`
- `--bmesh-numeric-font-variant`

Tone token names are specifically reserved for downstream packages such as `@bmesh/finance`.
```

## Implementation Tasks

### Task 1: Document The Token Contract

**Files:**

- Create: `docs/adr/0010-design-token-contract.md`
- Modify: `docs/plans/INDEX.md`

- [x] Create ADR-0010 using the Token Contract section above.
- [x] Add ADR-0010 to the Phase 6 `Relevant ADRs/Context` line in `docs/plans/INDEX.md`.
- [x] Run `git diff -- docs/adr/0010-design-token-contract.md`.
- [x] Commit with `docs(adr): add design token contract`.

### Task 2: Add Theme CSS Subpath Exports

**Files:**

- Modify: `packages/themes/package.json`
- Modify: `packages/themes/README.md`

- [x] Change `packages/themes/package.json` exports to include CSS subpaths:

```json
{
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    },
    "./tokens.css": "./dist/tokens.css",
    "./light.css": "./dist/light.css",
    "./dark.css": "./dist/dark.css",
    "./density-compact.css": "./dist/density-compact.css",
    "./density-comfortable.css": "./dist/density-comfortable.css",
    "./print.css": "./dist/print.css"
  },
  "sideEffects": [
    "**/*.css"
  ]
}
```

- [x] Update `packages/themes/README.md` with this import example:

```ts
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "@bmesh/themes/density-compact.css";
```

- [x] Add this scoped attribute example to `packages/themes/README.md`:

```html
<div data-bmesh-theme="light" data-bmesh-density="compact">
  <!-- grid here -->
</div>
```

- [x] Run `bun run typecheck`.
- [x] Add a no-op entrypoint test proving `@bmesh/themes/src/index.ts` exports no JavaScript API.
- [x] Commit with `feat(themes): expose css theme subpaths`.

### Task 3: Copy Package CSS During Builds

**Files:**

- Modify: `tsdown.config.ts`

- [x] Replace `copyReactStyles()` with `copyPackageStyles(name: string)`.
- [x] The helper copies every `*.css` file from `packages/<name>/src` into `packages/<name>/dist`.
- [x] Call `copyPackageStyles("react")` after React Compiler runs.
- [x] Call `copyPackageStyles("themes")` after the themes package builds.
- [x] Keep React Compiler limited to the React package.
- [x] Use this implementation shape:

```ts
const copyPackageStyles = async (name: string): Promise<void> => {
  const sourceDir = fromRoot("packages", name, "src");
  const outDir = fromRoot("packages", name, "dist");
  const files = (await readdir(sourceDir)).filter((file) => file.endsWith(".css"));
  await mkdir(outDir, { recursive: true });
  for (const file of files) {
    await copyFile(join(sourceDir, file), join(outDir, file));
  }
};

const afterBuild = (name: string): (() => Promise<void>) | undefined => {
  if (name === "react") {
    return async () => {
      await compileReactDist(fromRoot("packages", "react", "dist"));
      await copyPackageStyles("react");
    };
  }
  if (name === "themes") {
    return async () => {
      await copyPackageStyles("themes");
    };
  }
  return undefined;
};
```

- [x] Set `onSuccess: afterBuild(name)` in the tsdown config.
- [x] Run `BMESH_TSDOWN_PACKAGE=themes bun run build:packages`.
- [x] Confirm the build completes before theme CSS files exist; Task 4 verifies copied theme CSS outputs after creating the files.
- [x] Commit with `build: copy package css assets`.

### Task 4: Create Theme CSS Files

**Files:**

- Create: `packages/themes/src/tokens.css`
- Create: `packages/themes/src/light.css`
- Create: `packages/themes/src/dark.css`
- Create: `packages/themes/src/density-compact.css`
- Create: `packages/themes/src/density-comfortable.css`
- Create: `packages/themes/src/print.css`

- [x] Add `tokens.css` with custom-property defaults and theme-agnostic baseline rules. Use `:where(:root)`, not `:where(.bmesh)`, so ancestor-scoped theme attributes can override inherited defaults:

```css
:where(:root) {
  --bmesh-color-surface: Canvas;
  --bmesh-color-surface-raised: Canvas;
  --bmesh-color-border: CanvasText;
  --bmesh-color-text: CanvasText;
  --bmesh-color-muted: GrayText;
  --bmesh-color-accent: Highlight;
  --bmesh-tone-danger-bg: Canvas;
  --bmesh-tone-danger-fg: CanvasText;
  --bmesh-tone-danger-border: CanvasText;
  --bmesh-tone-success-bg: Canvas;
  --bmesh-tone-success-fg: CanvasText;
  --bmesh-tone-success-border: CanvasText;
  --bmesh-tone-warning-bg: Canvas;
  --bmesh-tone-warning-fg: CanvasText;
  --bmesh-tone-warning-border: CanvasText;
  --bmesh-tone-info-bg: Canvas;
  --bmesh-tone-info-fg: CanvasText;
  --bmesh-tone-info-border: CanvasText;
  --bmesh-tone-neutral-bg: Canvas;
  --bmesh-tone-neutral-fg: CanvasText;
  --bmesh-tone-neutral-border: CanvasText;
  --bmesh-row-height: 32px;
  --bmesh-row-padding-block: 4px;
  --bmesh-row-hover-bg: transparent;
  --bmesh-row-selected-bg: transparent;
  --bmesh-row-border-color: transparent;
  --bmesh-cell-padding-inline: 8px;
  --bmesh-cell-focus-outline-color: Highlight;
  --bmesh-cell-focus-outline-width: 2px;
  --bmesh-cell-focus-outline-offset: -2px;
  --bmesh-header-bg: Canvas;
  --bmesh-header-fg: CanvasText;
  --bmesh-header-border-block-end: CanvasText;
  --bmesh-header-resize-handle-color: CanvasText;
  --bmesh-font-family: system-ui, sans-serif;
  --bmesh-font-size: 13px;
  --bmesh-font-size-compact: 12px;
  --bmesh-font-size-comfortable: 14px;
  --bmesh-numeric-font-variant: tabular-nums;
}
```

- [x] Add `light.css` using only `:where([data-bmesh-theme="light"])` scoped selectors for token values and paint rules.
- [x] Add `dark.css` using only `:where([data-bmesh-theme="dark"])` scoped selectors for token values and paint rules.
- [x] Include paint rules for `.bmesh`, `.bmesh-header`, `.bmesh-header-cell`, `.bmesh-row`, `.bmesh-cell`, `.bmesh-row-selected`, `.bmesh-cell-focused`, `.bmesh-cell-selected`, `.bmesh-cell-range-selected`, `.bmesh-error-banner`, `.bmesh-empty-state`, `.bmesh-loading-skeleton-row`, `.bmesh-column-resize-handle`, and column drop indicators.
- [x] Add numeric alignment and tabular numbers for both header and data cells in a theme-agnostic selector in `tokens.css`:

```css
:where([data-bmesh-column-type="number"]),
:where([data-bmesh-column-type="currency"]) {
  font-variant-numeric: var(--bmesh-numeric-font-variant);
  text-align: end;
}
```

- [x] Add `density-compact.css`:

```css
:where([data-bmesh-density="compact"]) {
  --bmesh-row-height: 28px;
  --bmesh-row-padding-block: 2px;
  --bmesh-cell-padding-inline: 6px;
  --bmesh-font-size: var(--bmesh-font-size-compact);
}
```

- [x] Add `density-comfortable.css`:

```css
:where([data-bmesh-density="comfortable"]) {
  --bmesh-row-height: 40px;
  --bmesh-row-padding-block: 8px;
  --bmesh-cell-padding-inline: 12px;
  --bmesh-font-size: var(--bmesh-font-size-comfortable);
}
```

- [x] Add `print.css` scoped to print media and currently rendered rows:

```css
@media print {
  :where(.bmesh) {
    contain: none;
    overflow: visible;
  }

  :where(.bmesh-viewport) {
    contain: none;
    overflow: visible;
  }

  :where(.bmesh-row) {
    break-inside: avoid;
    page-break-inside: avoid;
  }

  :where([data-bmesh-column-type="actions"]) {
    display: none;
  }
}
```

- [x] Run `BMESH_TSDOWN_PACKAGE=themes bun run build:packages`.
- [x] Commit with `feat(themes): add scoped light dark density and print css`.

### Task 5: Add Column Type Markers In React

**Files:**

- Modify: `packages/react/src/components/cell.tsx`
- Modify: `packages/react/src/components/header-cell.tsx`
- Modify: `packages/react/src/components/header-cell.test.tsx`
- Modify: `packages/react/src/components/cell.test.tsx`

- [x] Add a helper near each component or shared within the component module:

```ts
const columnTypeOf = <TRow,>(column: NormalizedColumn<TRow>): string => {
  if (column.kind === "schema") return column.column.type;
  return column.overlay.type ?? "custom";
};
```

- [x] Add `data-bmesh-column-type={columnTypeOf(column)}` to the `HeaderCell` root `div`.
- [x] Add `data-bmesh-column-type={columnTypeOf(column)}` to all `Cell` render paths: overlay renderer, registered renderer, and `DefaultTextCell`.
- [x] If `DefaultTextCell` does not currently forward the attribute, add a typed prop such as `columnType` or `dataColumnType` and render it as `data-bmesh-column-type`.
- [x] Update header tests to assert a numeric/currency header has the marker.
- [x] Update cell tests to assert default text, overlay-rendered, and registered custom cells preserve the marker.
- [x] Run `bun run test packages/react/src/components/header-cell.test.tsx packages/react/src/components/cell.test.tsx`.
- [x] Commit with `feat(react): expose column type markers for themes`.

### Task 6: Add Structural CSS Audit

**Files:**

- Modify: `package.json`
- Modify: `bun.lock`
- Create: `packages/react/src/styles.css.audit.test.ts`
- Create: `docs/STRUCTURAL-CSS-ALLOWLIST.md`

- [x] Add PostCSS as a dev dependency:

```sh
bun add -d postcss
```

- [x] Create `packages/react/src/styles.css.audit.test.ts`.
- [x] Parse `packages/react/src/styles.css` with PostCSS.
- [x] Fail on these properties anywhere in React structural CSS:

```ts
const bannedProperties = new Set([
  "color",
  "background",
  "background-color",
  "border",
  "border-color",
  "border-block",
  "border-block-color",
  "border-block-start",
  "border-block-start-color",
  "border-block-end",
  "border-block-end-color",
  "border-inline",
  "border-inline-color",
  "border-inline-start",
  "border-inline-start-color",
  "border-inline-end",
  "border-inline-end-color",
  "font-family",
  "font-size",
  "font-weight",
  "box-shadow",
  "text-shadow",
  "transform",
  "filter",
  "opacity",
  "text-align",
]);
```

- [x] Fail on `padding` and `padding-*` unless the declaration value is `0`.
- [x] Normalize zero values before checking padding. Treat `0`, `0px`, `0 0`, `0px 0px`, and `0 0 0 0` as allowed zero padding values; reject any mixed or non-zero padding value.
- [x] Allow layout, sizing, positioning, `contain`, `touch-action`, `pointer-events`, `cursor`, `clip`, `clip-path`, `white-space`, and `outline-offset` only when `outline-offset` uses `var(--bmesh-...)`.
- [x] Add a generated-block style section to `docs/STRUCTURAL-CSS-ALLOWLIST.md` that documents banned and allowed properties.
- [x] In the test, read the doc and assert it includes the allowlist version string exported by the test module:

```ts
const allowlistVersion = "phase-06-v1";
```

- [x] Run `bun run test packages/react/src/styles.css.audit.test.ts`.
- [x] Commit with `test(react): audit structural css boundary`.

### Task 7: Wire Themes Into The Examples App

**Files:**

- Modify: `apps/examples/package.json`
- Modify: `apps/examples/src/basic.tsx`
- Modify: `apps/examples/vite.config.ts`
- Modify: `bun.lock`

- [x] Add `@bmesh/themes` to `apps/examples/package.json` dependencies.
- [x] Run `bun install` after changing `apps/examples/package.json`.
- [x] Import every theme stylesheet in `apps/examples/src/basic.tsx`:

```ts
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "@bmesh/themes/dark.css";
import "@bmesh/themes/density-compact.css";
import "@bmesh/themes/density-comfortable.css";
import "@bmesh/themes/print.css";
```

- [x] Add local state:

```ts
const [theme, setTheme] = useState<"light" | "dark">("light");
const [density, setDensity] = useState<"normal" | "compact" | "comfortable">("normal");
const [direction, setDirection] = useState<"ltr" | "rtl">("ltr");
```

- [x] Put `data-bmesh-theme={theme}`, `data-bmesh-density={density === "normal" ? undefined : density}`, and `dir={direction}` on the existing `.examples-shell` wrapper.
- [x] Keep the existing development-only `window.gridApi = api` exposure in `basic.tsx`; browser tests use this convention to wait for the grid and inspect state.
- [x] When `density === "normal"`, omit the density attribute entirely. This is the default density path.
- [x] Add three compact controls in the examples toolbar:
  - Theme select with light/dark.
  - Density select with normal/compact/comfortable.
  - Direction select with ltr/rtl.
- [x] Keep controls outside `.bmesh` so the grid root layout remains unchanged.
- [x] Add a dev-server Vite alias for `@bmesh/themes/*.css` so source CSS is used without requiring prebuilt theme CSS.
- [x] Run `bun --cwd apps/examples run build`.
- [x] Commit with `feat(examples): add theme density and direction controls`.

### Task 8: Add Browser Coverage For Themes

**Files:**

- Create: `apps/examples/tests/bmesh-themes.spec.ts`
- Create: `apps/examples/tests/bmesh-themes.spec.ts-snapshots/visual/*.png`

- [x] Add a helper that opens the examples page and waits for the grid:

```ts
const waitForGrid = async (page: Page): Promise<void> => {
  await page.goto("/");
  await page.waitForFunction(() => "gridApi" in window, undefined, { timeout: 10_000 });
  await expect(page.locator('[role="grid"]')).toBeVisible();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
};
```

- [x] Add tests that select and screenshot:
  - unthemed fallback with no `data-bmesh-theme` or `data-bmesh-density` attribute.
  - light normal ltr.
  - dark normal ltr.
  - light compact ltr.
  - dark comfortable ltr.
  - light normal rtl.
- [x] Store screenshots under Playwright's spec snapshot directory by passing path arrays:

```ts
await expect(page.locator('[role="grid"]')).toHaveScreenshot(["visual", "bmesh-light.png"]);
```

- [x] Add a print-media screenshot test:

```ts
await page.emulateMedia({ media: "print" });
await expect(page.locator('[role="grid"]')).toHaveScreenshot(["visual", "bmesh-print.png"]);
```

- [x] Include a real actions column in the example and assert print media hides it so the print snapshot has an observable behavior.

- [x] In the same file, assert numeric markers exist on both the Amount header and Amount cell:

```ts
await expect(page.locator('[role="columnheader"][data-bmesh-column-id="amount"]')).toHaveAttribute(
  "data-bmesh-column-type",
  "currency",
);
await expect(page.locator('[role="gridcell"][data-bmesh-column-id="amount"]').first()).toHaveAttribute(
  "data-bmesh-column-type",
  "currency",
);
```

- [x] Run `bun run test:browser --update-snapshots` locally to create screenshots.
- [x] Run `bun run test:browser`.
- [x] Commit with `test(examples): cover scoped themes`.

### Task 9: Verify Package Boundary And Build

**Files:**

- Modify as needed based on verification output.

- [x] Run `rg ':root\\[data-bmesh-theme|\\.bmesh-theme-' packages/themes/src` and confirm it returns no matches.
- [x] Run `rg '\\[data-bmesh-theme' packages/themes/src` and inspect every match; each selector containing `[data-bmesh-theme` must be wrapped in `:where(...)`.
- [x] Run `rg '\\[data-bmesh-density' packages/themes/src` and inspect every match; each selector containing `[data-bmesh-density` must be wrapped in `:where(...)`.
- [x] Run `rg ':where\\(\\.bmesh\\).*--bmesh-' packages/themes/src/tokens.css` and confirm it returns no matches.
- [x] Run `BMESH_TSDOWN_PACKAGE=themes bun run build:packages`.
- [x] Confirm these files exist:
  - `packages/themes/dist/tokens.css`
  - `packages/themes/dist/light.css`
  - `packages/themes/dist/dark.css`
  - `packages/themes/dist/density-compact.css`
  - `packages/themes/dist/density-comfortable.css`
  - `packages/themes/dist/print.css`
- [x] Run `bun run lint`.
- [x] Run `bun run typecheck`.
- [x] Run `bun run test packages/react/src packages/themes/src`.
- [x] Run `bun run test:browser`.
- [x] Run `bun run test:browser:dist` and assert package dist CSS subpath exports apply tokens in the example app.
- [x] Run `bun run build`.
- [x] Commit with `chore: verify theme package`.

## Exit Criteria

- `@bmesh/themes` exports `./tokens.css`, `./light.css`, `./dark.css`, `./density-compact.css`, `./density-comfortable.css`, and `./print.css`.
- `@bmesh/themes` supports per-grid theme and density scoping through `data-bmesh-theme` and `data-bmesh-density`.
- `tokens.css` defaults do not shadow ancestor-scoped theme attributes.
- No `.bmesh-theme-*` or `:root[data-bmesh-theme="..."]` selector forms are shipped.
- Every bundled theme selector uses `:where(...)` to keep specificity at zero.
- `@bmesh/react` exposes `data-bmesh-column-type` on header cells and data cells.
- Numeric and currency columns render with tabular numbers and `text-align: end` through theme CSS, not structural CSS.
- `packages/react/src/styles.css.audit.test.ts` fails on visual rules in React structural CSS.
- `docs/STRUCTURAL-CSS-ALLOWLIST.md` documents the structural CSS boundary and is checked by the audit test.
- `docs/adr/0010-design-token-contract.md` locks the v1 token names, especially tone tokens for `@bmesh/finance`.
- Examples demonstrate unthemed fallback, light, dark, compact, comfortable, RTL, and print-media modes.
- `print.css` documents and implements print styling for currently rendered rows only.
- Verification passes:
  - `bun run lint`
  - `bun run typecheck`
  - `bun run test packages/react/src packages/themes/src`
  - `bun run test:browser`
  - `bun run build`

## Phase 7 Handoff Notes

Do not start Phase 7 from the short roadmap summary alone. Incorporate the reviewed filtering feedback before drafting the detailed Phase 7 plan:

- `ColumnFilterModel` must be a discriminated union, not `{ value: unknown }`.
- Column filter UI is one predicate per column in v1.
- Column filters and programmatic filters are independent state slices merged as one root `and(...)`.
- Toolbar should be a public sibling component, not a row inside `.bmesh`.
- BaseUI filter controls own debounce behavior internally.
- Filter popovers are non-modal popovers, not dialogs.
- Filter message keys are public API.
- Date filters are date-only with `YYYY-MM-DD` model values in v1.
