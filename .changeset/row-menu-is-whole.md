---
"@bmesh/react": patch
---

The menu behind the "⋮" button of an actions column is no longer cut off by its cell. It opens in the top layer of the browser, below its button or above it where there is no room, in a grid that is lower than the menu and in a dialog too. It moves with its row in a scroll, and is away while the button is scrolled out of the grid. An action with `requiresConfirm` closes the menu before it asks, and the focus comes back to the menu's button or cell after the answer.

One menu is open at a time, and a press elsewhere closes it. When it is higher than the room in the window it scrolls. It can also be seen on a page that turns off all animations.

**For themes:** the open menu is a popover with `position: fixed`, so a rule for `.bmesh-actions-kebab-menu` that sets `position`, an inset or a `margin` can move it away from its button. It has a border and the raised surface of the theme, and its items stand below each other. A browser that has popovers but no CSS anchor positioning shows it in the middle of the window.
