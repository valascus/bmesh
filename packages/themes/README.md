# @hbfs-grid/themes

**Tier: Optional UI default.** Standalone visual themes for hbfs-grid. Provides CSS theme tokens, color schemes, density settings, and print styling via subpath exports. The grid is fully usable unthemed; install this for a pretty-out-of-the-box look.

## Install

```sh
npm install @hbfs-grid/themes
```

## Minimal example

Import theme CSS subpaths to apply styles:

```ts
import "@hbfs-grid/themes/tokens.css";
import "@hbfs-grid/themes/light.css";
import "@hbfs-grid/themes/density-compact.css";
```

## Scoped Themes

Apply themes to specific container elements using `data-hbfs-grid-theme` and `data-hbfs-grid-density` attributes:

```html
<div data-hbfs-grid-theme="light" data-hbfs-grid-density="compact">
  <!-- grid here -->
</div>
```

## Available Exports

- `./tokens.css` - CSS custom properties for theme tokens
- `./light.css` - Light color scheme
- `./dark.css` - Dark color scheme
- `./density-compact.css` - Compact density settings
- `./density-comfortable.css` - Comfortable density settings
- `./print.css` - Print-specific styles
- `./conditional.css` - Conditional-formatting tone classes
- `./finance.css` - Account cell tone colors (pair with `@hbfs-grid/finance`)

## Docs

See the [hbfs-grid documentation](https://hbfs-grid-io.github.io/hbfs-grid/) and the [getting started](https://hbfs-grid-io.github.io/hbfs-grid/getting-started/) guide.
