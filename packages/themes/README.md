# @bmesh/themes

**Tier: Optional UI default.** Standalone visual themes for bmesh. Provides CSS theme tokens, color schemes, density settings, and print styling via subpath exports. The grid is fully usable unthemed; install this for a pretty-out-of-the-box look.

## Install

```sh
npm install @bmesh/themes
```

## Minimal example

Import theme CSS subpaths to apply styles:

```ts
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "@bmesh/themes/density-compact.css";
```

Then name the theme (and the density) on an element above the grid; without `data-bmesh-theme` a theme paints
nothing. The menus and dialogs of `@bmesh/base-ui`, which are drawn in `<body>`, take it over from there:

```html
<html data-bmesh-theme="light" data-bmesh-density="compact">
```

The tokens are declared in `@layer bmesh`, the rules that paint are outside any layer. The theming page shows
how to let the utilities of Tailwind 4 win over them.

## A theme of your own

Import `tokens.css` and `rules.css`, then set the custom properties under `[data-bmesh-theme="your-name"]`.
You write no rule for the grid. The [theming page](https://valascus.github.io/bmesh/theming/) has every token
and an example for shadcn/ui and Tailwind.

## Scoped Themes

Apply themes to specific container elements using `data-bmesh-theme` and `data-bmesh-density` attributes:

```html
<div data-bmesh-theme="light" data-bmesh-density="compact">
  <!-- grid here -->
</div>
```

## Available Exports

- `./tokens.css` - CSS custom properties for theme tokens
- `./rules.css` - The painting of the grid, which reads the tokens (the two schemes import it)
- `./light.css` - Light color scheme
- `./dark.css` - Dark color scheme
- `./density-compact.css` - Compact density settings
- `./density-comfortable.css` - Comfortable density settings
- `./print.css` - Print-specific styles
- `./conditional.css` - Conditional-formatting tone classes
- `./finance.css` - Account cell tone colors (pair with `@bmesh/finance`)

## Docs

See the [bmesh documentation](https://valascus.github.io/bmesh/) and the [getting started](https://valascus.github.io/bmesh/getting-started/) guide.
