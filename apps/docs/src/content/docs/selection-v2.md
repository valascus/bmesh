---
title: Selection v2 (scoped selection algebra)
summary: The pure `Sel.*` selection algebra — base, group rules, id exceptions, scope, policies, `toFilter` and counts with precision.
group: reference
order: 33
---

> **Algebra only; the grid still uses the legacy selection.** `Sel.*` is exported so apps and
> adapters can be written against it now. The grid adopts it in a later phase (P5 stream b).

A `ScopedSelection` (`Selection` in master plan §7.1) describes the selected rows without listing
them:

- `base`: `"none"` or `"all"`. Select all is `base: "all"`, never a root rule.
- `scope`: a `QueryScope` (`filter`, `search`, `params`, `computedColumns`). The universe that `base`
  and the rules refer to.
- `rules`: one `GroupRule` per ticked or unticked group, keyed by its `GroupPathKey`.
- `include` / `exclude`: id exceptions with the parent path they were toggled under (`null` = unknown).
- `range`: the Shift-range layer for `rangeMode: "replace-layer"` (`SelectionRangeLayer`).

Precedence is **id exception → deepest rule → base**. Setting a rule deletes every rule and id entry
under it (I1), so no ordering is needed.

```ts
import { encodePathKey, Sel, type QueryScope } from "@bmesh/core";

const scope: QueryScope<Item> = { filter: activeOnly };
let s = Sel.empty(scope, ["currency"]);
const gbp = encodePathKey([{ field: "currency", value: "GBP" }]);

s = Sel.setGroup(s, { pathKey: gbp, rowCount: 120, dataVersion: 1 }, "all");
s = Sel.toggleRow(s, "item-7", gbp, false); // untick one row inside the ticked group

Sel.isSelected(s, "item-7", gbp); // false
Sel.triState(s, gbp); // "partial"
Sel.count(s, 500, 1); // { value: 119, precision: "exact" }
Sel.toFilter(s); // { kind: "expr", expr: … currency = GBP ∧ ¬ id-in [item-7] … }
```

## Group paths

`encodePathKey(path)` turns a `GroupPath` (a list of `GroupKey` `{ field, value }`) into an
injective `GroupPathKey` string; `decodePathKey` reverses it. `null`, `""`, `"null"`, `NaN`, numbers
and numeric strings, booleans, dates (ISO) and the empty Guid all stay distinct. A key is a string
prefix of another exactly when it is an ancestor: `isAncestorKey`, `isSameOrAncestorKey`,
`ancestorOrSelfKeys`, `parentPathKey` and `pathKeyDepth` work on the encoded key. `ROOT_PATH_KEY` is
the empty path; `Sel.triState(s, ROOT_PATH_KEY)` is the header checkbox.

## Functions

| Function                                                                 | What it does                                                                                                                 |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `Sel.empty(scope, groupBy)` (alias `Sel.none`)                           | Nothing selected.                                                                                                            |
| `Sel.selectAll(s)` / `Sel.clear(s)`                                      | `base: "all"` / `"none"`; rules and ids cleared. O(1).                                                                       |
| `Sel.toggleRow(s, id, parent, on)` (alias `Sel.setRow`)                  | One row; never inverts another (INV-6).                                                                                      |
| `Sel.setGroup(s, node, mode)`                                            | Whole-group rule (`SelectionGroupNode`), I1 + I2.                                                                            |
| `Sel.groupToggleTarget(s, path, behaviour)`                              | The mode a group click applies per `groupToggleFromPartial`.                                                                 |
| `Sel.applyRange(s, range, mode)`                                         | A resolved `SelectionRangeInput`: `toggle-to-target` or `replace-layer`.                                                     |
| `Sel.isSelected`, `Sel.effectiveMode`, `Sel.triState`, `Sel.headerState` | Reads.                                                                                                                       |
| `Sel.count(s, total, totalVersion)`                                      | `{ value, precision }`; `exact` only when every input shares one data version (INV-7).                                       |
| `Sel.toFilter(s)`                                                        | A `SelectionFilter` for exactly the selected rows (`id-in`, `not`, `false` nodes).                                           |
| `Sel.needsMaterialisation(s)`                                            | `false` for an ids-only selection.                                                                                           |
| `Sel.onQueryChange(s, changed, next, nextGroupBy, policy, repath)`       | The policy for a query change (below). Returns a `SelectionQueryChangeResult` with `dropped` parts (`SelectionDroppedPart`). |
| `Sel.refreshCounts`, `Sel.repathIds`                                     | Re-read rule counts, apply resolved paths; never change membership.                                                          |
| `Sel.removeIds`, `Sel.pruneMissing`                                      | Forget deleted ids; prune include ids `materialise` did not return.                                                          |
| `Sel.serialize` / `Sel.deserialize`                                      | `SerializedSelection` JSON form (no scope, no range layer).                                                                  |
| `unionSelections(a, b)`                                                  | App-level union (`SelectionUnion`): `empty`, `filter`, `ids` or `requires-materialisation`.                                  |

`SelectionIdEntry` is the `{ kind, path }` record of an id exception.

## Query-change policy

`SelectionPolicy.onQueryChange` is one `SelectionQueryMode` or a map per `SelectionPolicyFacet`
(`filter`, `search`, `params`, `groupBy`). A facet missing from the map uses `narrow`.

| Mode                 | filter / search / params                                           | groupBy                                        |
| -------------------- | ------------------------------------------------------------------ | ---------------------------------------------- |
| `follow`             | scope replaced; everything kept; count `approximate` until re-read | no rules: kept, ids re-pathed; rules: narrowed |
| `narrow`             | base, rules, range and exclude ids dropped; include ids kept       | same as `follow`                               |
| `clear`              | everything cleared                                                 | everything cleared                             |
| `clear-if-described` | cleared if `needsMaterialisation`, else kept                       | same as `follow`                               |

A groupBy change never widens a selection. Sort and computed-column changes drop only the range
layer. `Sel.policies` holds the council defaults: `library` (`narrow`), `itemsPage` (`follow`) and
`financePane` (`{ filter: "clear", params: "clear", search: "clear-if-described", groupBy: "narrow" }`,
`replace-layer`, `invert-stored`).

`TriState` is `"all" | "partial" | "none"`.
