# Structural CSS in the React shell, themes in a separate package

`@hbfs-grid/react` ships only *structural* CSS — the minimum needed for the grid to function (sticky positioning, scroll containers, overflow rules, grid layout). It contains no visual opinions: no `color`, no `border`, no `font-family`, no `padding` beyond what's structurally required. Visual styling lives in `@hbfs-grid/themes` as standalone CSS files (`light.css`, `dark.css`) that target semantic class names (`.hbfs-grid`, `.hbfs-grid-row`, `.hbfs-grid-cell`, `.hbfs-grid-header`, etc.) using `--hbfs-grid-*` design tokens declared as CSS custom properties. Users either import a default theme, override individual tokens, or write a fully custom theme. There is no runtime CSS-in-JS anywhere in the package.

"Beautiful by default" is a stated goal, but committing to CSS-in-JS would have meant per-cell-render runtime cost — fatal for a grid where live patches re-render thousands of cells per second. Splitting structural from visual lets consumers either get pretty-out-of-the-box (import a theme) or pure-headless (skip the themes package, write their own CSS). The Radix / shadcn pattern in 2026.

## Considered Options

- CSS-in-JS (emotion / styled) — rejected; runtime cost on every render, tied to a CSS-in-JS lib.
- Tailwind classnames baked in — rejected; couples the package to Tailwind's design tokens and forces consumers to either run Tailwind or import its compiled CSS.
- Fully headless, no CSS at all — rejected; doesn't deliver the "beautiful by default" differentiator.
- Themes bundled inside `@hbfs-grid/react` — rejected; separating them lets themes evolve independently and lets third-party themes ship as standalone packages.

## Consequences

- Discipline required: any visual rule (color, border, font) in `@hbfs-grid/react`'s structural CSS is a bug. Custom themes will fight it.
- `@hbfs-grid/themes` is a tiny package that may end up co-versioned with `@hbfs-grid/react` to avoid mismatch confusion.
