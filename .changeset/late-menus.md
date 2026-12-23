---
"@bmesh/base-ui": minor
---

A page with many columns opens faster: the menus of the column headers, the "+" that inserts a column, the filter control and the dialogs of the toolbar mount the parts of Base UI with their first press or key, and not with the grid. Nothing changes for the user: the buttons are there from the start with their name, `aria-haspopup` and `aria-expanded`, they stay the same elements, and the first click or key opens the menu. A test that looks for the parts of Base UI before the first press finds only the button.

`BMeshToolbarPopover` also takes a function as its children: it gets a way to close the dialog.
