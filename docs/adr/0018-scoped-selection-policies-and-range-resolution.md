# Scoped selection model, selection policies and range resolution

Status: Accepted (2026-12-23; phase P5, all streams). The checkbox column is `columns: [selectionColumn({ header, width, pin })]`: its options sit on the column, agreed by the owner on 2026-12-23 (DV-05-49). Selection is an option of `createGrid`, approved by the owner on 2026-12-22 (see "Opt-in"). Supersedes the selection parts of ADR-0011 ("All-matching selection scope" and "Selection lifecycle"); its partial-apply rules stand. Source: the master plan D-10, D-11, D-12, §7.1, §7.5, §8.4; deviations DV-05-1 to DV-05-48 in the earlier plan.

ADR-0011 knew two selections: a list of ids, and "all matching" with excluded ids. Neither can say "this group", so ticking a group meant loading its rows. And a deselected row that was not loaded could flip the meaning of the whole selection.

## Decision

### The model

- A selection is `base` (`none` or `all`) under a `scope` (the query it was made in), `rules` for whole groups, and `include` / `exclude` ids with the group each row was in.
- **An id wins over a rule, the deepest rule wins over the one above it, and rules win over the base.** Setting a rule deletes the rules and ids under it, so no order has to be kept.
- Changing one id changes that id only, loaded or not. `Sel.toFilter` gives the server a filter for exactly the rows that `isSelected` says.
- A row that the user unticked stays unticked when it leaves the ticked group and comes back.
- A selection is saved with its scope. A select-all or a ticked group is restored only under the query and over the data (`Adapter.sourceId`) it was made in; otherwise only the ticked ids are, and `selectionNarrowed` says what went. A saved selection that is not understood is refused as a whole.
- Ticking a group or everything covers the rows of the current query. Rows ticked before that the filter hides are dropped, and `selectionNarrowed` names them.
- Lines under a row (`childRows`) are never selected, counted or summed.
- Cell ranges are not part of it: they have their own state, method and event.

### On a query change

`SelectionPolicy.onQueryChange` is one mode, or one per facet: `follow` (keep it for the new query), `narrow` (keep the ticked ids), `clear`, `clear-if-described` (clear unless it is a list of ids). The library default is `narrow`; the Items page uses `follow`; the finance pane clears on a filter change, as it does today. **A change of grouping never widens a selection**: with group rules present only the ticked ids stay. This is the one deliberate difference from finance.

### Answers

**An answer speaks for the moment it was asked at.** The grid counts what it hears (landings, patches, refreshes) and remembers for each selected or excepted id when it last heard of its row and of its group. An answer is taken for an id only when nothing was heard about it since, and what it leaves open is asked again. Look-ups, materialised rows, counts and sums all follow this rule.

### Counts

A count is `exact` only when everything in it was read since the last change that could have moved it. The grid keeps a generation number for that:

- A refresh, an invalidate, a new filter, a live insert, delete or `group-update`, and a start after a stop begin a new generation. Value patches and toggles do not.
- The total, the count of each rule, and every excepted id must have been seen in this generation. An answer that was on its way when a later change arrived does not count as seen.
- When that is not so after something landed, the grid asks `adapter.countSelection` once, 150 ms later. A toggle never asks. Without the capability the count stays `approximate`.

### Rows for an action

An action gets exactly the selected rows, or an error that says that the data changed. Ticked rows are asked for by id. The pages of a select-all have to fit together, and are read once more when they do not (DV-05-43).

### Rows of selected ids

They are kept outside the block cache, replaced by every answer and patch that carries them, and never evicted. A row is captured when it is ticked only from a copy that is up to date: live patches change the loaded rows of flat views, but not those of grouped ones. Until one lands, the id is in `missingIds`. A row that was not read again since a refresh is still given, but a sum over it is not `exact`.

An id whose group is unknown while the view is grouped is looked up with `aux:resolve-paths`. Until then `snapshot.selectionResolving` is set, group checkboxes are disabled and `toggleGroupSelection` is refused, because a group rule could not tell whether the id is under it. After a refresh, ids that did not come back into view are looked up again, without disabling anything: their rows may have changed groups unheard.

### Shift-range

A range is resolved to ids over the rows on display: loaded rows from the cache, gaps with `getRowIds` or the group's child query. Collapsed groups add nothing. More than the limit (1,000) is trimmed toward the anchor and reported. The anchor goes stale only when the query changes or its row leaves the display. `rangeMode` says how it is applied: `toggle-to-target` (Items page) or `replace-layer` (finance). `Sel.applyRange` has both.

A range is fixed **when the gesture is made**: the rows on display between its ends, what is not loaded between them, the open groups and the query. The answers about its gaps are used only when they can be nothing else than what was there (DV-05-34 has the rule). Rows that are deleted meanwhile are left out; any other announced change that could matter makes the grid read once more, and then select nothing and say so. A newer gesture, Escape, a query change, `stop()`, `destroy()` and 30 seconds without an answer give the range up. The functions are `selectRange(api, id)` for the gesture, `cancelRange(api)`, and `resolveRange(api, anchor, focus)` for the rows alone.

### A search and params are reserved in the scope (council budgets r9, Y2)

`QueryScope` has a place for `search` and `params`, and nothing uses it yet. What a server calls a search is not `contains`, so writing it down as that would select other rows than the user sees, and would become the contract. Until it is decided how they are sent, a select-all under a search of the adapter's own, or under params, takes the loaded rows by id. `Sel.toFilter` throws for whole groups or a select-all with either, `Sel.deserialize` refuses them, a union of them has to be materialised, and a saved one is dropped with the reason `search-or-params`: never widened. The capability `selectionSearchAndParams` is reserved for adapters that can take them. It is false when absent, and the grid sends neither without it. So that a new kind of filter can come later, an adapter refuses a kind that it does not know, and never ignores it; `adapterContract` checks that.

### Opt-in

`createGrid` selects rows only with `selection: scopedSelection(policy?)`; `useGridApi` passes it by itself. The model costs a grid that does not select about 0.2 KB instead of 4. Without the option nothing fails silently: methods that return a result return an error, as do an export of the selection and `applyState` with one, and `selectRows`, `deselectRows` and `clearSelection` emit one development warning (`option-missing`). `materialiseSelection`, `getSelectionSummary`, `peekSelectionSummary` and `toggleGroupSelection` are functions, so an app pays only for those it imports. To make selection built in, default the option in `create-grid.ts`.

## Considered options

- **An ordered list of rules.** Not needed once a rule deletes what is under it.
- **Plain id sets.** They cannot tell which ids a group toggle covers without a request.
- **Always clear on a query change** (ADR-0011). The prototype keeps a selection while filtering, and finance keeps ticked rows while searching.
- **A collapsed group inside a Shift-range becomes a rule.** It would select rows nobody saw.
- **Trust the server total after a live insert or delete.** The answer may or may not have counted the change already; the count could be wrong by one and still say `exact`.

## Consequences

- `Selection` has a new shape. States saved with the old one still restore; the count of a restored rule is not exact before it is read again.
- Headless callers of `createGrid` that select rows have to add the option.
- An adapter whose group keys differ from the row values has to implement `normaliseGroupKey`, or ids move to the wrong group when the grouping changes.
- After a live insert or delete under a select-all the count says "about" for a moment, and costs one request when the adapter can count.

## Note, 2026-12-28

The reserved capability `selectionSearchAndParams` is removed: nothing read it. It can come back with the code that sends a search or params.

A ticked group is refused when no filter finds exactly its rows (ADR-0017). A saved selection with such a group keeps only its ticked ids: without the one group, a select-all would stand for more rows than the user chose.

A `cell-update` can give another id to a ticked row that is not loaded. Nobody has the row, so the new value is put into any row that the grid has seen: when the id changes with it, the field is part of the id. The tick is dropped then, as for a row that is loaded, and `events.selectionNarrowed` says it with `reason: "new-id"`: a lost tick that is said is better than one that goes to the next row with the old id. To move the tick to the new id was rejected: an id can be made of more fields than the one that came.

`getRowId` is code of the app, so the row that is made up is a copy with the methods and getters of the real one, and an unchanged copy is asked first. When that one gives no id, or another one, as with a private field of a class, nothing is known and the mark stays. When only the new value makes `getRowId` throw, the id reads that field: the mark goes, unless the value did not change. Values that come before any row has landed wait for the first rows. The event names a row that was left out of a select-all too: it is in it from then on.
