import { err, gridError, type AdapterResult } from "../adapter/errors";
import type { GridApi } from "../grid/grid-api";
import { encodePathKey } from "../group-tree/path-key";
import { groupToggleTarget, setGroup } from "./sel";
import { selectionHostOf } from "./selection-host";

/**
 * A click on a group's checkbox (master plan §8.4.3): selects or deselects every row of the group,
 * loaded or not. `mode` defaults to the target of `SelectionPolicy.groupToggleFromPartial` (OD-11).
 * `groupId` is the row id of a loaded group row. An error while `snapshot.selectionResolving` is set:
 * group checkboxes are disabled then (§8.4.4b). A ticked group covers its rows in the current query:
 * rows of it that were ticked before and that the filter hides are dropped (I1), and
 * `events.selectionNarrowed` names them, after one `matches` request when some may be hidden.
 */
export const toggleGroupSelection = <TRow>(
  api: GridApi<TRow>,
  groupId: string,
  mode?: "all" | "none",
): AdapterResult<void> => {
  const host = selectionHostOf(api, "toggleGroupSelection");
  if (!host.ok) return host;
  const { areGroupsCurrent, fetch, groupTree, version } = host.value;
  const row = groupTree.renderRow(groupId);
  if (row?.kind !== "group") {
    return err(gridError("validation", `Group "${groupId}" is not loaded.`));
  }
  if (api.getSnapshot().selectionResolving) {
    // An id of this group that is not known to be in it would keep its state.
    return err(gridError("validation", "The groups of the selected rows are still being read."));
  }
  const { path, rowCount } = row.group;
  const pathKey = encodePathKey(path.map((p) => ({ field: String(p.field), value: p.key })));
  // A count that a refresh is about to replace, or from before a patch, is not one of this generation.
  const current = groupTree.isListed(pathKey) && !fetch.isOutdated() && areGroupsCurrent();
  const node = { pathKey, rowCount: rowCount ?? null, dataVersion: current ? version() : -1 };
  const selection = api.getSelection();
  const { groupToggleFromPartial } = api.getSelectionPolicy();
  const target = mode ?? groupToggleTarget(selection, node.pathKey, groupToggleFromPartial);
  const result = api.setSelection(setGroup(selection, node, target));
  if (target === "all") void host.value.noteHidden(selection);
  return result;
};
