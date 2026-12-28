---
title: Theming
summary: The light and dark themes, a theme of your own with custom properties only, the cascade layer and every token.
group: features
order: 4
---

`@bmesh/themes` is plain CSS. The rules that paint the grid stand once, in `rules.css`, and read custom
properties (tokens). A theme is a set of values for them. `data-bmesh-theme` on an ancestor of the grid
turns the rules on.

Load the file of every theme that you name. The rules turn on for any name, so `data-bmesh-theme="dark"` with
only `light.css` paints a grid whose colours are missing. With `tokens.css` it takes the system colours, and
the hovered and the selected row have no background.

```tsx
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "@bmesh/themes/dark.css";

<div data-bmesh-theme="light">
  <BMesh api={api} aria-label="Accounts" />
</div>;
```

Menus, popovers and the confirm dialog of `@bmesh/base-ui` open in `<body>`, or in the `portalContainer` of the
grid. When one opens it takes over the `data-bmesh-theme` and `data-bmesh-density` of the element around its
grid, so it looks like the grid also when the theme is on a `<div>`. Only the two attributes go with it: see
[a theme of your own](#a-theme-of-your-own) for where your variables belong.

| File                      | What it holds                                                                                                                           |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `tokens.css`              | A default for every token (system colours), and the styles that need no theme: menus, popovers, the confirm dialog                      |
| `rules.css`               | The painting of grid, header, rows, cells and states, and of the bulk bar, banner and filter chips. It turns on with `data-bmesh-theme` |
| `light.css`, `dark.css`   | Values only. Each imports `rules.css`                                                                                                   |
| `density-compact.css`     | Smaller rows, padding and text, for `data-bmesh-density="compact"`                                                                      |
| `density-comfortable.css` | Larger ones, for `data-bmesh-density="comfortable"`                                                                                     |
| `conditional.css`         | The five [tone classes](../conditional-formatting/)                                                                                     |
| `finance.css`             | The badges and bars of [`@bmesh/finance`](../finance/)                                                                                  |
| `print.css`               | Print                                                                                                                                   |

## A theme of your own

Import `tokens.css` and `rules.css`, give your theme a name, and set the tokens. You write no rule for the
grid. This one follows the variables of [shadcn/ui](https://ui.shadcn.com/) on Tailwind, so it turns dark
with your `.dark` class:

```css
[data-bmesh-theme="app"] {
  --bmesh-color-surface: var(--background);
  --bmesh-color-surface-raised: var(--card);
  --bmesh-color-border: var(--border);
  --bmesh-color-text: var(--foreground);
  --bmesh-color-muted: var(--muted-foreground);
  --bmesh-color-accent: var(--primary);
  --bmesh-cell-focus-outline-color: var(--ring);
  --bmesh-header-bg: var(--muted);
  --bmesh-header-fg: var(--foreground);
  --bmesh-header-border-block-end: var(--border);
  --bmesh-header-resize-handle-color: var(--ring);
  --bmesh-row-border-color: var(--border);
  --bmesh-column-divider-color: var(--border);
  --bmesh-row-hover-bg: var(--muted);
  --bmesh-row-selected-bg: var(--accent);
  --bmesh-row-stripe-bg: var(--background);
  --bmesh-row-changed-accent: var(--primary);
  --bmesh-tone-danger-bg: color-mix(in srgb, var(--destructive) 14%, var(--background));
  --bmesh-tone-danger-fg: color-mix(in srgb, var(--destructive) 70%, var(--foreground));
  --bmesh-tone-danger-border: var(--destructive);
  --bmesh-tone-success-bg: color-mix(in srgb, #16a34a 14%, var(--background));
  --bmesh-tone-success-fg: color-mix(in srgb, #16a34a 55%, var(--foreground));
  --bmesh-tone-success-border: #16a34a;
  --bmesh-tone-warning-bg: color-mix(in srgb, #d97706 14%, var(--background));
  --bmesh-tone-warning-fg: color-mix(in srgb, #d97706 55%, var(--foreground));
  --bmesh-tone-warning-border: #d97706;
  --bmesh-tone-info-bg: color-mix(in srgb, #2563eb 14%, var(--background));
  --bmesh-tone-info-fg: color-mix(in srgb, #2563eb 55%, var(--foreground));
  --bmesh-tone-info-border: #2563eb;
  --bmesh-tone-neutral-bg: var(--muted);
  --bmesh-tone-neutral-fg: var(--muted-foreground);
  --bmesh-tone-neutral-border: var(--border);
  --bmesh-font-family: var(--font-sans, system-ui, sans-serif);
}
```

```tsx
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/rules.css";

<div data-bmesh-theme="app">
  <BMesh api={api} aria-label="Accounts" />
</div>;
```

- Set the variables on `[data-bmesh-theme="app"]`, not on a class of the same `<div>`: what opens in `<body>`
  takes over the attribute, and no class. With variables on a class, put that class on `<html>`, or give the grid
  a `portalContainer` inside of the `<div>`.
- Give `--bmesh-row-hover-bg` and `--bmesh-row-selected-bg` opaque colours when columns are pinned: a pinned
  pane takes the colour of its row, and the other cells scroll under it.
- Older shadcn themes keep bare numbers in their variables. Write `hsl(var(--background))` there.
- Contrast is yours to check: text needs 4.5:1 on its background (WCAG 1.4.3).
- Set your values outside any cascade layer, or in a layer after `bmesh`. In a layer before it, the defaults of
  `tokens.css` win when `data-bmesh-theme` is on `<html>`.

## Your CSS and the cascade layer

The tokens of the themes are declared in `@layer bmesh`. The rules that paint are outside any cascade layer:

- A reset for `*` or the preflight of Tailwind 3 that is loaded before the themes, and Tailwind 4 in either
  order, leave the padding and the lines of the grid alone.
- Most rules have no specificity, so a class of your own changes the look: `.bmesh-row { background: … }`
  paints the rows, and the hovered and the selected row keep their colours.
- A token that you set outside a layer, on the element with `data-bmesh-theme` or below it, wins over the value
  of the theme.

The filter button of a column is a funnel with a theme, and the word "Filter" without one. The word stays in the
page, so this brings it back:

```css
[data-bmesh-column-filter-trigger] {
  inline-size: auto;
  padding-inline: 6px;
  font-size: var(--bmesh-font-size);
}
[data-bmesh-column-filter-trigger]::before {
  display: none;
}
```

### Tailwind 4: let utilities win

The utilities of Tailwind 4 are in a cascade layer, so they lose against the rules of a theme. To turn that
round, import the themes into the layer `bmesh`, from your CSS file:

```css
@layer theme, base, bmesh-structural-fallback, bmesh, components, utilities;
@import "tailwindcss";
@import "@bmesh/themes/tokens.css" layer(bmesh);
@import "@bmesh/themes/light.css" layer(bmesh);
@import "@bmesh/themes/dark.css" layer(bmesh);
```

`light.css` and `dark.css` bring `rules.css` with them. A theme of your own imports `rules.css` itself.

- Import every file of `@bmesh/themes` here and none from JavaScript. The rules of a JavaScript import stay
  outside the layer, and loaded first it puts `bmesh` before the preflight, which then takes the lines of the
  grid off the rules in the layer.
- `@bmesh/react/styles.css` may stay a JavaScript import. Keep `bmesh-structural-fallback` in the first line:
  it is the layer of the backgrounds that `@bmesh/react` gives a grid without a theme.
- Now every rule outside a layer wins over the theme, a reset for `*` too: put it into a layer before `bmesh`.
- A utility on rows, such as a background, now also hides the hover and selection colours.

The structural styles of `@bmesh/react` and `@bmesh/editing` are mostly outside a layer. They do what the
grid needs to work, so a theme does not override them.

## Tokens

The names are stable ([ADR-0010](https://github.com/valascus/bmesh/blob/main/docs/adr/0010-design-token-contract.md)). Set a token on the
element that has `data-bmesh-theme`, or below it.

### Colours

| Token                          | Used for                                                                      |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `--bmesh-color-surface`        | Background of the grid, rows and menus                                        |
| `--bmesh-color-surface-raised` | Tooltips, the row menu and notices                                            |
| `--bmesh-color-border`         | Borders                                                                       |
| `--bmesh-color-text`           | Text                                                                          |
| `--bmesh-color-muted`          | Secondary text                                                                |
| `--bmesh-color-accent`         | Selection tints, links, marks and outlines                                    |
| `--bmesh-color-scheme`         | `light` or `dark`: what the browser draws in the fields of the filter popover |
| `--bmesh-dialog-backdrop`      | What lies over the page behind the confirm dialog                             |
| `--bmesh-dialog-shadow`        | The shadow of the confirm dialog                                              |

### Header

| Token                                | Used for                                                   |
| ------------------------------------ | ---------------------------------------------------------- |
| `--bmesh-header-bg`                  | Background                                                 |
| `--bmesh-header-fg`                  | Text                                                       |
| `--bmesh-header-border-block-end`    | The line under the header                                  |
| `--bmesh-header-resize-handle-color` | The resize handle on hover and the line of a resize        |
| `--bmesh-header-height`              | Height; the grid writes it once a density is set           |
| `--bmesh-header-group-height`        | Height of the row of column groups; not set: as the header |

### Rows

| Token                             | Used for                                                             |
| --------------------------------- | -------------------------------------------------------------------- |
| `--bmesh-row-hover-bg`            | The row under the pointer                                            |
| `--bmesh-row-selected-bg`         | A selected row                                                       |
| `--bmesh-row-selected-tint`       | Share of the accent over the cells of a selected row                 |
| `--bmesh-row-stripe-bg`           | Every other row                                                      |
| `--bmesh-row-banded-bg`           | What an odd row takes: the stripe, or the surface with banding off   |
| `--bmesh-row-border-color`        | The line under a row                                                 |
| `--bmesh-column-divider-color`    | The line between columns                                             |
| `--bmesh-row-changed-bg`          | A row that `applyPending()` changed                                  |
| `--bmesh-row-changed-accent`      | The bar at the start of a changed row                                |
| `--bmesh-paired-highlight-bg`     | A row with `bmesh-paired-highlight` ([linked grids](../multi-grid/)) |
| `--bmesh-paired-highlight-accent` | Its bar                                                              |

`data-look-banded` and `data-look-lines` of the [look options](../density-look/) set the striping and the line
tokens again.

### Cells and states

| Token                                     | Used for                                                                   |
| ----------------------------------------- | -------------------------------------------------------------------------- |
| `--bmesh-cell-focus-outline-color`        | Focus outline                                                              |
| `--bmesh-cell-focus-outline-width`        | Its width                                                                  |
| `--bmesh-cell-focus-outline-offset`       | Its offset                                                                 |
| `--bmesh-cell-range-selected-tint`        | Share of the accent over a selected range                                  |
| `--bmesh-cell-range-selected-on-row-tint` | The same in a selected row, on top of its tint                             |
| `--bmesh-cell-flash-duration`             | How long a changed cell flashes                                            |
| `--bmesh-loading-skeleton-tint`           | Share of the muted colour in a loading row                                 |
| `--bmesh-select-all-banner-tint`          | Share of the accent in the bulk bar and the select-all banner              |
| `--bmesh-stale-color`                     | Text of rows and totals of the previous query, else between muted and text |

The two tints of a range add up: with `s` for `--bmesh-row-selected-tint` and `r` for the range tint, set the
on-row one to `(r - s) / (1 - s)`.

### Tones

| Token                         | Used for                                  |
| ----------------------------- | ----------------------------------------- |
| `--bmesh-tone-danger-bg`      | Background, error banner, flash downwards |
| `--bmesh-tone-danger-fg`      | Text                                      |
| `--bmesh-tone-danger-border`  | Border                                    |
| `--bmesh-tone-success-bg`     | Background, flash upwards                 |
| `--bmesh-tone-success-fg`     | Text                                      |
| `--bmesh-tone-success-border` | Border                                    |
| `--bmesh-tone-warning-bg`     | Background                                |
| `--bmesh-tone-warning-fg`     | Text                                      |
| `--bmesh-tone-warning-border` | Border                                    |
| `--bmesh-tone-info-bg`        | Background                                |
| `--bmesh-tone-info-fg`        | Text                                      |
| `--bmesh-tone-info-border`    | Border                                    |
| `--bmesh-tone-neutral-bg`     | Background, empty state                   |
| `--bmesh-tone-neutral-fg`     | Text                                      |
| `--bmesh-tone-neutral-border` | Border                                    |

### Size and type

| Token                                 | Used for                              |
| ------------------------------------- | ------------------------------------- |
| `--bmesh-row-height`                  | Smallest height of a row              |
| `--bmesh-row-padding-block`           | Padding of cells, top and bottom      |
| `--bmesh-cell-padding-inline`         | Padding of cells, start and end       |
| `--bmesh-font-family`                 | Font                                  |
| `--bmesh-font-size`                   | Text size                             |
| `--bmesh-font-size-compact`           | Text size of the compact density      |
| `--bmesh-font-size-comfortable`       | Text size of the comfortable density  |
| `--bmesh-numeric-font-variant`        | Digits of number and currency columns |
| `--bmesh-actions-gap`                 | Space between row action buttons      |
| `--bmesh-selection-room`              | Height of the line of a selection     |
| `--bmesh-column-resize-handle-width`  | Width of the resize handle            |
| `--bmesh-column-drop-indicator-width` | Width of the line of a column move    |

### Editing

The editing package reads the colours and tones above. These three names are kept for your own rules; no rule
of bmesh reads them.

| Token                           | Meant for                         |
| ------------------------------- | --------------------------------- |
| `--bmesh-editing-pending-color` | Text of a value that is not saved |
| `--bmesh-editing-error-color`   | Text of a value that failed       |
| `--bmesh-draft-band-bg`         | Background of new items           |

## Values that the grid writes

The grid sets these itself. Read them if you need them; do not set them.

| Token                         | What it says                                                |
| ----------------------------- | ----------------------------------------------------------- |
| `--bmesh-group-row-height`    | Height of group rows, once a density is set                 |
| `--bmesh-reserve-top`         | Room that an overlay takes at the top of the grid           |
| `--bmesh-reserve-bottom`      | The same at the bottom                                      |
| `--bmesh-scroll-x`            | Horizontal scroll, in a browser without scroll timelines    |
| `--bmesh-dir`                 | `-1` from right to left, by the nearest `dir`; else not set |
| `--bmesh-mirror`              | The same for an arrow that points along the text            |
| `--bmesh-text-direction`      | The same as a word, for a menu item                         |
| `--bmesh-menu-left`           | The same for the left edge of a row menu                    |
| `--bmesh-menu-right`          | The same for its right edge                                 |
| `--bmesh-group-start`         | Where a group of columns starts, for its label              |
| `--bmesh-group-width`         | How wide it is                                              |
| `--bmesh-resize-x`            | Where the line of a column resize stands                    |
| `--bmesh-draft-gutter`        | Room for the scrollbar beside new items                     |
| `--bmesh-confidence-value`    | The value of a confidence bar                               |
| `--bmesh-cell-focused`        | Marks the focused cell                                      |
| `--bmesh-cell-range-selected` | Marks a cell of the selected range                          |
