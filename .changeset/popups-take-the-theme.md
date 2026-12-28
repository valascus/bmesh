---
"@bmesh/base-ui": minor
"@bmesh/core": patch
"@bmesh/react": patch
---

Menus, popovers and the confirm dialog take over `data-bmesh-theme` and `data-bmesh-density` of the element around
their grid when they open. With the theme on a `<div>` a dark grid had a white dialog. Set the variables of a
theme of your own on `[data-bmesh-theme="your-name"]`: a class on that `<div>` does not reach them.

`BMeshExportMenu` opens in the `portalContainer` of its grid and reads the direction where its button is.
