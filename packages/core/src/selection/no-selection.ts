import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import { EMPTY_SELECTION_STATE, library, nothingSelected } from "./sel";
import { NO_SELECTION } from "./selection-host";
import type { SelectionModel } from "./selection-store";

declare const process: { readonly env: Record<string, string | undefined> };

const refused = (): AdapterResult<void> => err(gridError("validation", NO_SELECTION));
const nothing = (): void => {};

/**
 * The model of a grid created without `selection`: nothing is ever selected. The methods that return a
 * result say why, and so do an export of the selection and `applyState` with one; the others, and an
 * initial state with a selection, emit one development warning per grid.
 */
export const noSelection: SelectionModel = {
  create({ ctx }) {
    let ignored = nothing;
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      ignored = () =>
        ctx.diagnostics.warn({
          kind: "option-missing",
          option: "selection",
          message: NO_SELECTION,
        });
    }
    /** A saved selection that selects something is not dropped in silence. */
    const selects = (saved: unknown): boolean => {
      const { base, kind, rules, include, rowIds } = (saved ?? {}) as Record<string, unknown>;
      return (
        base === "all" ||
        kind === "all-matching" ||
        [rules, include, rowIds].some((list) => Array.isArray(list) && list.length > 0)
      );
    };
    return {
      save: () => EMPTY_SELECTION_STATE,
      start: nothing,
      halt: nothing,
      countsStale: nothing,
      announced: nothing,
      noteRows: nothing,
      notePatch: nothing,
      pruneDeleted: nothing,
      noteGroups: nothing,
      onQueryCommitted: nothing,
      read: (raw) =>
        selects(raw) ? err(gridError("validation", NO_SELECTION)) : ok(nothingSelected()),
      init: (raw) => void (selects(raw) && ignored()),
      change: () => nothing,
      exportPayload: () => err(gridError("validation", NO_SELECTION)),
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
