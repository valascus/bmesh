# @bgrid/themes

**Tier: Optional UI default.** Standalone visual themes for bgrid. Provides CSS theme tokens, color schemes, density settings, and print styling via subpath exports. The grid is fully usable unthemed; install this for a pretty-out-of-the-box look.

## Install

```sh
npm install @bgrid/themes
```

## Minimal example

Import theme CSS subpaths to apply styles:

```ts
import "@bgrid/themes/tokens.css";
import "@bgrid/themes/light.css";
import "@bgrid/themes/density-compact.css";
```

## Scoped Themes

Apply themes to specific container elements using `data-bgrid-theme` and `data-bgrid-density` attributes:

```html
<div data-bgrid-theme="light" data-bgrid-density="compact">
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
- `./finance.css` - Account cell tone colors (pair with `@bgrid/finance`)

## Docs

See the [bgrid documentation](https://bgrid-io.github.io/bgrid/) and the [getting started](https://bgrid-io.github.io/bgrid/getting-started/) guide.
