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
