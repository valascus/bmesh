---
"@bmesh/core": minor
"@bmesh/react": minor
---

Interaction policy, keyboard map and roving focus (master plan D-22, D-35, §8.17, §8.20). Core adds `InteractionOptions` with the D-22 defaults (`rowClick: "replace"`, `contextMenuSelection: "preserve"`, `escape: "clear-range"`, `rangeLimit: 1000`; `resolveInteractionOptions`), the open-row host (`interactionOf(api)`: `setOpenRow`, `getOpenRow`, `getOpenRowData`, and the `openRow`, `rowDoubleClick`, `cellActivate` and `editRejected` events) and the edit seams runtime (`editSeamsOf(api)`: the single `canEdit` gate, `startEdit`, single-writer `setCellEditState`). React replaces the per-row handlers with one set of listeners on the Grid element, makes the Grid one tab stop with roving focus (the header row is navigable; the viewport and the column resize handle are no longer tab stops; nested controls are `tabIndex=-1`), adds Enter/F2/Space/Shift+Space/Shift+Enter/Alt+ArrowDown and widget mode, and reaches rows outside the loaded window with PageDown and Ctrl+End. Behaviour changes: a right-click no longer selects the row, Escape no longer clears the row selection, and `aria-current` marks the open row instead of the focused cell.
