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

Custom properties prefixed with `--hbfs-grid-` are allowed. Structural layout, sizing, positioning, containment, interaction, clipping, whitespace, generated content, overflow, and stacking declarations are allowed through the audit allowlist.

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
`user-select`
`-webkit-user-select`
`white-space`
`z-index`

`outline-offset` is allowed only when its value is a `var(--hbfs-grid-...)` reference.
<!-- structural-css-allowlist:end -->

## Positioner hosts (ADR-0014)

`.hbfs-grid-row-positioner` and `.hbfs-grid-pinned-row-positioner` are private virtualization hosts.
They own `transform`/`block-size`/`position`/`inset` (some via inline style in JSX) and receive
no consumer classes/styles. The public semantic boxes (`.hbfs-grid-row`, `.hbfs-grid-pinned-row`,
`.hbfs-grid-group-row`, `.hbfs-grid-detail-row`, `.hbfs-grid-cell`) carry conditional classes/styles.

## Actions / bulk toolbar class names (Phase 11)

Phase 11 adds structural-only public class names for the actions column, kebab menu, and the
selection-aware bulk toolbar: `.hbfs-grid-actions-cell`, `.hbfs-grid-actions-kebab`,
`.hbfs-grid-actions-kebab-menu`, `.hbfs-grid-action-button`, `.hbfs-grid-bulk-toolbar`,
`.hbfs-grid-bulk-clear`, and `.hbfs-grid-toolbar-selection`. These follow the same policy — structural
layout only, zero visual opinions — and pair with the reserved `.hbfs-grid-cell-tone-*` tone
classes that `@hbfs-grid/themes` colors.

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

## Multi-grid (Phase 19)

`@hbfs-grid/multi-grid` renders a structural `.hbfs-grid-multi-grid` container
(`data-hbfs-grid-multi-grid-layout="side-by-side" | "stacked"`) with two
`.hbfs-grid-multi-grid-pane` children. These ship in `@hbfs-grid/multi-grid` and carry
layout only. The partner-highlight color contract is `.hbfs-grid-paired-highlight`
(applied to the public `.hbfs-grid-row` / `.hbfs-grid-pinned-row` box via the T0.7
highlight path); colors live in `@hbfs-grid/themes` (`light.css` / `dark.css`), never
in the package CSS.
