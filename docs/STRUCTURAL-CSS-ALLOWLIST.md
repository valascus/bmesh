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
They own `transform`/`block-size`/`position`/`inset` (some via inline style in JSX; a data row has its
place in `inset-block-start`, the other rows in `transform`) and receive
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

## Partner-row highlight

`@bmesh/multi-grid` renders nothing and ships no CSS (ADR-0020). `.bmesh-paired-highlight` is a
theme class that apps put on the public `.bmesh-row` / `.bmesh-pinned-row` box with
`api.highlight`; its colors live in `@bmesh/themes` (`light.css` / `dark.css`).
