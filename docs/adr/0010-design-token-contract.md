# Design token contract

`@bgrid/themes` exposes CSS custom properties as the public theming contract. Token names are stable from v1 onward and may only change additively. The concrete colors in bundled themes are examples, not public API.

## Selector convention

Theme and density CSS uses zero-specificity scoped selectors:

- `:where([data-bgrid-theme="light"])`
- `:where([data-bgrid-theme="dark"])`
- `:where([data-bgrid-density="compact"])`
- `:where([data-bgrid-density="comfortable"])`

The attributes can be placed on `<html>`, an app container, or a single grid wrapper.

## Stable tokens

- `--bgrid-color-surface`
- `--bgrid-color-surface-raised`
- `--bgrid-color-border`
- `--bgrid-color-text`
- `--bgrid-color-muted`
- `--bgrid-color-accent`
- `--bgrid-tone-danger-bg`
- `--bgrid-tone-danger-fg`
- `--bgrid-tone-danger-border`
- `--bgrid-tone-success-bg`
- `--bgrid-tone-success-fg`
- `--bgrid-tone-success-border`
- `--bgrid-tone-warning-bg`
- `--bgrid-tone-warning-fg`
- `--bgrid-tone-warning-border`
- `--bgrid-tone-info-bg`
- `--bgrid-tone-info-fg`
- `--bgrid-tone-info-border`
- `--bgrid-tone-neutral-bg`
- `--bgrid-tone-neutral-fg`
- `--bgrid-tone-neutral-border`
- `--bgrid-row-height`
- `--bgrid-row-padding-block`
- `--bgrid-row-hover-bg`
- `--bgrid-row-selected-bg`
- `--bgrid-row-border-color`
- `--bgrid-cell-padding-inline`
- `--bgrid-cell-focus-outline-color`
- `--bgrid-cell-focus-outline-width`
- `--bgrid-cell-focus-outline-offset`
- `--bgrid-header-bg`
- `--bgrid-header-fg`
- `--bgrid-header-border-block-end`
- `--bgrid-header-resize-handle-color`
- `--bgrid-font-family`
- `--bgrid-font-size`
- `--bgrid-font-size-compact`
- `--bgrid-font-size-comfortable`
- `--bgrid-numeric-font-variant`

Tone token names are specifically reserved for downstream packages such as `@bgrid/finance`.
