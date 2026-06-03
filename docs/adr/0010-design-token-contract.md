# Design token contract

`@hbfs-grid/themes` exposes CSS custom properties as the public theming contract. Token names are stable from v1 onward and may only change additively. The concrete colors in bundled themes are examples, not public API.

## Selector convention

Theme and density CSS uses zero-specificity scoped selectors:

- `:where([data-hbfs-grid-theme="light"])`
- `:where([data-hbfs-grid-theme="dark"])`
- `:where([data-hbfs-grid-density="compact"])`
- `:where([data-hbfs-grid-density="comfortable"])`

The attributes can be placed on `<html>`, an app container, or a single grid wrapper.

## Stable tokens

- `--hbfs-grid-color-surface`
- `--hbfs-grid-color-surface-raised`
- `--hbfs-grid-color-border`
- `--hbfs-grid-color-text`
- `--hbfs-grid-color-muted`
- `--hbfs-grid-color-accent`
- `--hbfs-grid-tone-danger-bg`
- `--hbfs-grid-tone-danger-fg`
- `--hbfs-grid-tone-danger-border`
- `--hbfs-grid-tone-success-bg`
- `--hbfs-grid-tone-success-fg`
- `--hbfs-grid-tone-success-border`
- `--hbfs-grid-tone-warning-bg`
- `--hbfs-grid-tone-warning-fg`
- `--hbfs-grid-tone-warning-border`
- `--hbfs-grid-tone-info-bg`
- `--hbfs-grid-tone-info-fg`
- `--hbfs-grid-tone-info-border`
- `--hbfs-grid-tone-neutral-bg`
- `--hbfs-grid-tone-neutral-fg`
- `--hbfs-grid-tone-neutral-border`
- `--hbfs-grid-row-height`
- `--hbfs-grid-row-padding-block`
- `--hbfs-grid-row-hover-bg`
- `--hbfs-grid-row-selected-bg`
- `--hbfs-grid-row-border-color`
- `--hbfs-grid-cell-padding-inline`
- `--hbfs-grid-cell-focus-outline-color`
- `--hbfs-grid-cell-focus-outline-width`
- `--hbfs-grid-cell-focus-outline-offset`
- `--hbfs-grid-header-bg`
- `--hbfs-grid-header-fg`
- `--hbfs-grid-header-border-block-end`
- `--hbfs-grid-header-resize-handle-color`
- `--hbfs-grid-font-family`
- `--hbfs-grid-font-size`
- `--hbfs-grid-font-size-compact`
- `--hbfs-grid-font-size-comfortable`
- `--hbfs-grid-numeric-font-variant`

Tone token names are specifically reserved for downstream packages such as `@hbfs-grid/finance`.
