---
title: Export and print
summary: CSV/TSV copy and Excel export of the current result set.
group: features
order: 15
---

Export and print (CSV/TSV copy and Excel export via `@bmesh/export-excel`) are documented in
Phase 15. The full guide lives at `docs/guides/export-print.md` and is owned by that phase's docs
DoD.

## Values that are not saved

With [cell editing](../editing/) a value can be on screen that the server does not have: typed, on its way,
refused or being checked. An export never has it. It takes the rows of the server or of the grid, and says
nothing about it. Check `session.getEditing().length` first when your users have to know. A copy gives what is
on screen.
