import { err, gridError, type AdapterResult } from "../adapter/errors";
import type { GridApi } from "../grid/grid-api";
import { groupToggleTarget, setGroup } from "./sel";
import { selectionHostOf } from "./selection-host";

/**
 * A click on a group's checkbox (master plan §8.4.3): selects or deselects every row of the group,
 * loaded or not. `mode` defaults to the target of `SelectionPolicy.groupToggleFromPartial` (OD-11).
 * `groupId` is the row id of a loaded group row. Sends no request.
 */
export const toggleGroupSelection = <TRow>(
  api: GridApi<TRow>,
  groupId: string,
  mode?: "all" | "none",
): AdapterResult<void> => {
  const host = selectionHostOf(api, "toggleGroupSelection");
  if (!host.ok) return host;
  const node = host.value.groupNode(groupId);
  if (!node) return err(gridError("validation", `Group "${groupId}" is not loaded.`));
  const selection = api.getSelection();
  const { groupToggleFromPartial } = api.getSelectionPolicy();
  return api.setSelection(
    setGroup(
      selection,
      node,
      mode ?? groupToggleTarget(selection, node.pathKey, groupToggleFromPartial),
    ),
  );
};
