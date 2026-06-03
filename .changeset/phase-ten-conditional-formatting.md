---
"@hbfs-grid/core": minor
"@hbfs-grid/react": minor
"@hbfs-grid/themes": minor
---

Add conditional formatting: class rules and inline styles on cells (`cellClassName`/`cellClassRules`/`cellStyle` overlay fields) and rows (`rowClassName`/`rowClassRules`/`rowStyle` grid options), applied to public semantic boxes via a single imperative composer with host/box separation (no denylist). Render `snapshot.highlights` on the row box. Thread `snapshot.locale`/`snapshot.messages` into the custom-renderer cell context. Reserve `hbfs-grid-cell-tone-*` / `hbfs-grid-row-tone-*` class names; themes ship their colors.
