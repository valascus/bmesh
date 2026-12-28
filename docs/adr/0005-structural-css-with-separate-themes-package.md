# Structural CSS in the React shell, themes in a separate package

`@bmesh/react` ships only _structural_ CSS — the minimum needed for the grid to function (sticky positioning, scroll containers, overflow rules, grid layout). It contains no visual opinions: no `color`, no `border`, no `font-family`, no `padding` beyond what's structurally required. Visual styling lives in `@bmesh/themes` as standalone CSS files (`light.css`, `dark.css`) that target semantic class names (`.bmesh`, `.bmesh-row`, `.bmesh-cell`, `.bmesh-header`, etc.) using `--bmesh-*` design tokens declared as CSS custom properties. Users either import a default theme, override individual tokens, or write a fully custom theme. There is no runtime CSS-in-JS anywhere in the package.

"Beautiful by default" is a stated goal, but committing to CSS-in-JS would have meant per-cell-render runtime cost — fatal for a grid where live patches re-render thousands of cells per second. Splitting structural from visual lets consumers either get pretty-out-of-the-box (import a theme) or pure-headless (skip the themes package, write their own CSS). The Radix / shadcn pattern in 2026.

## Considered Options

- CSS-in-JS (emotion / styled) — rejected; runtime cost on every render, tied to a CSS-in-JS lib.
- Tailwind classnames baked in — rejected; couples the package to Tailwind's design tokens and forces consumers to either run Tailwind or import its compiled CSS.
- Fully headless, no CSS at all — rejected; doesn't deliver the "beautiful by default" differentiator.
- Themes bundled inside `@bmesh/react` — rejected; separating them lets themes evolve independently and lets third-party themes ship as standalone packages.

## Consequences

- Discipline required: any visual rule (color, border, font) in `@bmesh/react`'s structural CSS is a bug. Custom themes will fight it.
- `@bmesh/themes` is a tiny package that may end up co-versioned with `@bmesh/react` to avoid mismatch confusion.

## Amendment (2026-12-28): tokens in the cascade layer `bmesh`, rules outside

The rules that the light and dark themes share are a file of their own, `rules.css`, which both import. The
token declarations of `@bmesh/themes` are in `@layer bmesh`. Its rules are in no layer.

With the rules in the layer too, any CSS of an app outside a layer won over them: `* { padding: 0 }`, the
preflight of Tailwind 3 before the themes, or Tailwind 4 loaded after them (its `base` came after `bmesh`)
took the padding and the lines of the grid, and `.bmesh-row { background }` hid hover and selection.

An app that wants Tailwind's utilities to win imports the themes with `layer(bmesh)` and names the order of
the layers itself. For that case `@bmesh/react` keeps what a theme overrides in its own layer,
`bmesh-structural-fallback`: the opaque background of grid and rows, and the `background` shorthand of the
panes (a theme tints the panes of a selected row). Only the panes' `background-color: inherit` stays outside.
The name is not `bmesh.…`: loaded first, it would put `bmesh` before the layer of a preflight.
