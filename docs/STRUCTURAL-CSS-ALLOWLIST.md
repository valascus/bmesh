# Structural CSS Allowlist

This document records the generated Phase 6 structural CSS audit rules for `packages/react/src/styles.css`.

<!-- structural-css-allowlist:start -->
allowlistVersion = "phase-06-v1"

## Banned visual properties

`color`
`background`
`background-color`
`border`
`border-color`
`border-block`
`border-block-color`
`border-block-start`
`border-block-start-color`
`border-block-end`
`border-block-end-color`
`border-inline`
`border-inline-color`
`border-inline-start`
`border-inline-start-color`
`border-inline-end`
`border-inline-end-color`
`font-family`
`font-size`
`font-weight`
`outline`
`outline-color`
`outline-style`
`outline-width`
`box-shadow`
`text-shadow`
`transform`
`filter`
`opacity`
`text-align`

## Padding

Padding declarations are allowed only when every value component normalizes to zero, such as `0`, `0px`, `0 0`, `0px 0px`, and `0 0 0 0`.

`padding`
`padding-block`
`padding-block-end`
`padding-block-start`
`padding-bottom`
`padding-inline`
`padding-inline-end`
`padding-inline-start`
`padding-left`
`padding-right`
`padding-top`

## Allowed structural properties

Custom properties prefixed with `--bgrid-` are allowed. Structural layout, sizing, positioning, containment, interaction, clipping, whitespace, generated content, overflow, and stacking declarations are allowed through the audit allowlist.

`block-size`
`box-sizing`
`clip`
`clip-path`
`contain`
`content`
`cursor`
`display`
`flex`
`grid-template-columns`
`grid-template-rows`
`inline-size`
`inset-block`
`inset-block-end`
`inset-block-start`
`inset-inline-end`
`inset-inline-start`
`margin`
`min-block-size`
`min-inline-size`
`overflow`
`pointer-events`
`position`
`touch-action`
`white-space`
`z-index`

`outline-offset` is allowed only when its value is a `var(--bgrid-...)` reference.
<!-- structural-css-allowlist:end -->

## Positioner hosts (ADR-0014)

`.bgrid-row-positioner` and `.bgrid-pinned-row-positioner` are private virtualization hosts.
They own `transform`/`block-size`/`position`/`inset` (some via inline style in JSX) and receive
no consumer classes/styles. The public semantic boxes (`.bgrid-row`, `.bgrid-pinned-row`,
`.bgrid-group-row`, `.bgrid-detail-row`, `.bgrid-cell`) carry conditional classes/styles.

## Actions / bulk toolbar class names (Phase 11)

Phase 11 adds structural-only public class names for the actions column, kebab menu, and the
selection-aware bulk toolbar: `.bgrid-actions-cell`, `.bgrid-actions-kebab`,
`.bgrid-actions-kebab-menu`, `.bgrid-action-button`, `.bgrid-bulk-toolbar`,
`.bgrid-bulk-clear`, and `.bgrid-toolbar-selection`. These follow the same policy — structural
layout only, zero visual opinions — and pair with the reserved `.bgrid-cell-tone-*` tone
classes that `@bgrid/themes` colors.

## Finance class-name contract (Phase 18)

`@bgrid/finance` emits structural-only class names on its cell content:
`bgrid-cell-finance`, `bgrid-cell-finance-status`, `bgrid-cell-finance-delta`,
`bgrid-cell-finance-confidence` (+ `-track` / `-fill` / `-text`),
`bgrid-cell-finance-arrow`, and `bgrid-cell-tone-{danger,success,warning,info,neutral}`,
plus a `data-bgrid-cell-finance-state` hook. The row-convention classes
`bgrid-row-{break,matched,pending,escalated}` are wired by consumers through
`rowClassName`/`rowClassRules` (Phase 10). All colors for these live in
`@bgrid/themes/finance.css` under `:where(...)` zero-specificity selectors;
`packages/react/src/styles.css` never references them, so the structural audit
rules are unchanged.

## Multi-grid (Phase 19)

`@bgrid/multi-grid` renders a structural `.bgrid-multi-grid` container
(`data-bgrid-multi-grid-layout="side-by-side" | "stacked"`) with two
`.bgrid-multi-grid-pane` children. These ship in `@bgrid/multi-grid` and carry
layout only. The partner-highlight color contract is `.bgrid-paired-highlight`
(applied to the public `.bgrid-row` / `.bgrid-pinned-row` box via the T0.7
highlight path); colors live in `@bgrid/themes` (`light.css` / `dark.css`), never
in the package CSS.
