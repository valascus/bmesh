import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import { EMPTY_SELECTION_STATE, library, nothingSelected } from "./sel";
import { NO_SELECTION } from "./selection-host";
import type { SelectionModel } from "./selection-store";

declare const process: { readonly env: Record<string, string | undefined> };

const refused = (): AdapterResult<void> => err(gridError("validation", NO_SELECTION));
const nothing = (): void => {};

/**
 * The model of a grid created without `selection`: nothing is ever selected. The methods that return a
 * result say why; the others emit one development warning per grid.
 */
export const noSelection: SelectionModel = {
  create({ ctx }) {
    let ignored = nothing;
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      let warned = false;
      ignored = () => {
        if (warned) return;
        warned = true;
        ctx.diagnostics.warn({
          kind: "option-missing",
          option: "selection",
          message: NO_SELECTION,
        });
      };
    }
    return {
      get: nothingSelected,
      set: nothing,
      save: () => EMPTY_SELECTION_STATE,
      start: nothing,
      countsStale: nothing,
      noteRows: nothing,
      notePatch: nothing,
      noteGroups: nothing,
      onQueryCommitted: nothing,
      adopted: nothing,
      rescope: () => ({
        selection: nothingSelected(),
        changed: false,
        scoped: false,
        dropped: [],
      }),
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
        selectRows: () => ignored(),
        deselectRows: () => ignored(),
        clearSelection: () => ignored(),
      },
    };
  },
};
