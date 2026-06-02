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
