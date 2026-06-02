---
"@bgrid/core": minor
"@bgrid/react": minor
"@bgrid/base-ui": minor
"@bgrid/themes": minor
---

Add select-all-across-pages: overloaded applyState with a derived
ClearableGridStatePatch and onUnknownRef field-class split (T0.1); selection
lifecycle invariant — row-delete prune by kind, view-change auto-clear,
all-matching filter-equality validation at every ingress, and an extended
selectionChange.source (T0.3); a precision-driven select-all banner via
useSelectionBanner + BGridSelectAllBanner; and all-matching-aware selection
rendering and Ctrl/Cmd+A escalation.
