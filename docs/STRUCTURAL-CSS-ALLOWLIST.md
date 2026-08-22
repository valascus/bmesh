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

Custom properties prefixed with `--bmesh-` are allowed. Structural layout, sizing, positioning, containment, interaction, clipping, whitespace, generated content, overflow, and stacking declarations are allowed through the audit allowlist.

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

`outline-offset` is allowed only when its value is a `var(--bmesh-...)` reference.
<!-- structural-css-allowlist:end -->

## Positioner hosts (ADR-0014)

`.bmesh-row-positioner` and `.bmesh-pinned-row-positioner` are private virtualization hosts.
They own `transform`/`block-size`/`position`/`inset` (some via inline style in JSX) and receive
no consumer classes/styles. The public semantic boxes (`.bmesh-row`, `.bmesh-pinned-row`,
`.bmesh-group-row`, `.bmesh-detail-row`, `.bmesh-cell`) carry conditional classes/styles.

## Actions / bulk toolbar class names (Phase 11)

Phase 11 adds structural-only public class names for the actions column, kebab menu, and the
selection-aware bulk toolbar: `.bmesh-actions-cell`, `.bmesh-actions-kebab`,
`.bmesh-actions-kebab-menu`, `.bmesh-action-button`, `.bmesh-bulk-toolbar`,
`.bmesh-bulk-clear`, and `.bmesh-toolbar-selection`. These follow the same policy — structural
layout only, zero visual opinions — and pair with the reserved `.bmesh-cell-tone-*` tone
classes that `@bmesh/themes` colors.

## Finance class-name contract (Phase 18)

`@bmesh/finance` emits structural-only class names on its cell content:
`bmesh-cell-finance`, `bmesh-cell-finance-status`, `bmesh-cell-finance-delta`,
`bmesh-cell-finance-confidence` (+ `-track` / `-fill` / `-text`),
`bmesh-cell-finance-arrow`, and `bmesh-cell-tone-{danger,success,warning,info,neutral}`,
plus a `data-bmesh-cell-finance-state` hook. The row-convention classes
`bmesh-row-{break,matched,pending,escalated}` are wired by consumers through
`rowClassName`/`rowClassRules` (Phase 10). All colors for these live in
`@bmesh/themes/finance.css` under `:where(...)` zero-specificity selectors;
`packages/react/src/styles.css` never references them, so the structural audit
rules are unchanged.

## Multi-grid (Phase 19)

`@bmesh/multi-grid` renders a structural `.bmesh-multi-grid` container
(`data-bmesh-multi-grid-layout="side-by-side" | "stacked"`) with two
`.bmesh-multi-grid-pane` children. These ship in `@bmesh/multi-grid` and carry
layout only. The partner-highlight color contract is `.bmesh-paired-highlight`
(applied to the public `.bmesh-row` / `.bmesh-pinned-row` box via the T0.7
highlight path); colors live in `@bmesh/themes` (`light.css` / `dark.css`), never
in the package CSS.
