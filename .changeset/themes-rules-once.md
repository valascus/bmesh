---
"@bmesh/themes": minor
"@bmesh/react": patch
---

The theme rules stand once, in the new `rules.css`, and every file of `@bmesh/themes` is in `@layer bmesh`.
`light.css` and `dark.css` set custom properties only, so a theme of your own needs `tokens.css`, `rules.css`
and values (the theming page has one for shadcn/ui and Tailwind). The bundled themes look as before.

What changes for an app:

- Your CSS outside a layer now wins over a theme, whatever its specificity. That includes a reset such as
  `* { padding: 0 }` or the preflight of Tailwind 3, which takes away the padding and the borders of cells:
  put it into a layer before `bmesh`. With Tailwind 4, declare `@layer theme, base, bmesh, components,
  utilities;` first.
- `rules.css` turns on for any value of `data-bmesh-theme`, not only `light` and `dark`.
- The flash animations are now `bmesh-cell-flash-up`, `-down` and `-neutral`, without the theme in the name.
- The unthemed fallback of `@bmesh/react` is the layer `bmesh.structural-fallback` (was
  `bmesh-structural-fallback`) and now holds the background of the pinned panes too.
