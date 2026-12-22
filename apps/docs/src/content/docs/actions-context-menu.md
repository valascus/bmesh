---
title: Actions and context menu
summary: Row actions, context menu, and the selection-aware bulk toolbar.
group: features
order: 11
---

Row actions, the context menu, and the selection-driven bulk toolbar are documented in Phase 11.
The full guide lives at `docs/guides/actions-context-menu-bulk-toolbar.md` and is owned by that
phase's docs DoD.

A bulk action gets the saved rows. With [cell editing](../editing/), check `session.getEditing()` before it
starts: a value that is typed, on its way or refused is not in them.
