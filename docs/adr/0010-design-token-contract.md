# Design token contract

`@bmesh/themes` exposes CSS custom properties as the public theming contract. Token names are stable from the first version onward and may only change additively. The concrete colors in bundled themes are examples, not public API.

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

## Amendment (2026-12-28): rules once, tokens in a cascade layer

- The rules that paint the grid stand once, in `rules.css`, and only read tokens. `light.css` and `dark.css`
  declare tokens and nothing else. A theme of an app therefore needs values only.
- The selector convention for the rules is `[data-bmesh-theme]` with any value. The values stay under
  `[data-bmesh-theme="light"]` and `[data-bmesh-theme="dark"]`.
- The declarations of tokens by the themes are in `@layer bmesh`, so a value of an app outside a layer wins.
  The rules are not (ADR-0005). The look options of `tokens.css` set tokens too and stay outside with the rules.
- What light and dark mixed differently is a token: `--bmesh-row-selected-tint`,
  `--bmesh-cell-range-selected-tint`, `--bmesh-cell-range-selected-on-row-tint`, `--bmesh-loading-skeleton-tint`
  and `--bmesh-select-all-banner-tint`. `tokens.css` declares their light values.
- The full list of tokens is the one on the docs page "Theming" (`apps/docs/src/content/docs/theming.md`), no
  longer the list above. `packages/themes/src/theme-tokens.test.ts` compares it with what the styles declare
  and read. The names stay stable and change only additively, among them three that no rule of bmesh reads:
  `--bmesh-draft-band-bg`, `--bmesh-editing-error-color` and `--bmesh-editing-pending-color`.

## Amendment (2026-12-28): the parts of `@bmesh/base-ui`

- The parts around the grid (bulk bar, select-all banner, filter chips, the buttons of the export menu and of a
  column filter) are painted in `rules.css`, under `[data-bmesh-theme]`.
- What opens in `<body>` stands outside of that element. The portal of each popup of base-ui takes over
  `data-bmesh-theme` and `data-bmesh-density` of the nearest element around its grid when it opens
  (`themeOfGrid`), but not where it stands in that same element already, whose variables hold there. Variables of
  a theme therefore belong on `[data-bmesh-theme="…"]`, not on a class.
- The confirm dialog, the filter popover and the export menu are painted in `tokens.css` without
  `[data-bmesh-theme]`, as the other menus were: with no theme around the grid they have the system colours.
- All of these rules have no specificity, so a class of an app wins.
- Three new tokens: `--bmesh-dialog-backdrop`, `--bmesh-dialog-shadow` and `--bmesh-color-scheme` (`normal`,
  `light` or `dark`, for what the browser draws in the fields of the filter popover).
