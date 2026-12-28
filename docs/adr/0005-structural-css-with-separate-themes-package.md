# Structural CSS in the React shell, themes in a separate package

`@bmesh/react` ships only *structural* CSS — the minimum needed for the grid to function (sticky positioning, scroll containers, overflow rules, grid layout). It contains no visual opinions: no `color`, no `border`, no `font-family`, no `padding` beyond what's structurally required. Visual styling lives in `@bmesh/themes` as standalone CSS files (`light.css`, `dark.css`) that target semantic class names (`.bmesh`, `.bmesh-row`, `.bmesh-cell`, `.bmesh-header`, etc.) using `--bmesh-*` design tokens declared as CSS custom properties. Users either import a default theme, override individual tokens, or write a fully custom theme. There is no runtime CSS-in-JS anywhere in the package.

"Beautiful by default" is a stated goal, but committing to CSS-in-JS would have meant per-cell-render runtime cost — fatal for a grid where live patches re-render thousands of cells per second. Splitting structural from visual lets consumers either get pretty-out-of-the-box (import a theme) or pure-headless (skip the themes package, write their own CSS). The Radix / shadcn pattern in 2026.

## Considered Options

- CSS-in-JS (emotion / styled) — rejected; runtime cost on every render, tied to a CSS-in-JS lib.
- Tailwind classnames baked in — rejected; couples the package to Tailwind's design tokens and forces consumers to either run Tailwind or import its compiled CSS.
- Fully headless, no CSS at all — rejected; doesn't deliver the "beautiful by default" differentiator.
- Themes bundled inside `@bmesh/react` — rejected; separating them lets themes evolve independently and lets third-party themes ship as standalone packages.

## Consequences

- Discipline required: any visual rule (color, border, font) in `@bmesh/react`'s structural CSS is a bug. Custom themes will fight it.
- `@bmesh/themes` is a tiny package that may end up co-versioned with `@bmesh/react` to avoid mismatch confusion.

## Amendment (2026-12-28): the cascade layer `bmesh`

Every rule of `@bmesh/themes` is in `@layer bmesh`, so CSS of an app outside a layer wins over it whatever its
specificity, and Tailwind utilities do when the app orders its layers `theme, base, bmesh, components,
utilities`. The price: an unlayered reset wins over the theme as well.

The structural styles of `@bmesh/react` and `@bmesh/editing` stay mostly outside a layer, so they win over a
theme. A structural declaration that a theme has to override goes into `@layer bmesh.structural-fallback`,
which loses against every rule that is in `bmesh` itself, in any order of the imports. Today: the opaque
background of grid and rows, and `background: inherit` of the panes (a theme tints the panes of a selected row).

The rules that the light and dark themes share are a file of their own, `rules.css`, which both import.
