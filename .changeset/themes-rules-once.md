---
"@bmesh/themes": minor
"@bmesh/react": patch
---

The theme rules stand once, in the new `rules.css`. `light.css` and `dark.css` set custom properties only, so
a theme of your own needs `tokens.css`, `rules.css` and values (the theming page has one for shadcn/ui and
Tailwind). The bundled themes look as before.

- The token declarations of `@bmesh/themes` are in `@layer bmesh`; the rules are outside any layer, as before.
- With Tailwind 4, `@import "@bmesh/themes/light.css" layer(bmesh);` lets utilities win over a theme. The
  theming page has the whole recipe.
- `rules.css` turns on for any value of `data-bmesh-theme`, not only `light` and `dark`. A value whose file is
  not loaded (`dark` with only `light.css`) now gives a grid with missing colours: load that file.
- The flash animations are now `bmesh-cell-flash-up`, `-down` and `-neutral`, without the theme in the name.
- `@bmesh/react` keeps the `background` shorthand of the pinned panes in its `bmesh-structural-fallback`
  layer, so that a theme in a layer can tint them.
