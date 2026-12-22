import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import { EMPTY_SELECTION_STATE, library, nothingSelected } from "./sel";
import type { SelectionModel } from "./selection-store";

const MESSAGE =
  "This grid has no row selection: pass `selection: scopedSelection()` to createGrid.";
const refused = (): AdapterResult<void> => err(gridError("validation", MESSAGE));
const nothing = (): void => {};

/**
 * The model of a grid created without `selection`: nothing is ever selected. Gestures do nothing, and
 * the methods that return a result say why.
 */
export const noSelection: SelectionModel = {
  create: () => ({
    get: nothingSelected,
    set: nothing,
    save: () => EMPTY_SELECTION_STATE,
    start: nothing,
    countsStale: nothing,
    noteRows: nothing,
    notePatch: nothing,
    noteGroups: nothing,
    row: () => undefined,
    prune: nothing,
    onQueryCommitted: nothing,
    adopted: nothing,
    rescope: () => ({ selection: nothingSelected(), changed: false, dropped: [] }),
    restore: () => ({ selection: nothingSelected(), cleared: false }),
    exportPayload: () => ok({ selection: { kind: "explicit", rowIds: [] } }),
    api: {
      getSelection: nothingSelected,
      getSelectionCount: () => ({ value: 0, precision: "exact" }),
      isRowSelected: () => false,
      getSelectedRows: () => ({ rows: [], missingIds: [] }),
      setSelection: refused,
      selectAllMatching: refused,
      setSelectionPolicy: refused,
      getSelectionPolicy: () => library,
      selectRows: nothing,
      deselectRows: nothing,
      clearSelection: nothing,
    },
  }),
};
