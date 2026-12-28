/** The one answer of a grid to what needs an option that it was made without. */
import { err, gridError, type AdapterResult } from "../../adapter/errors";
import type { CopyCellsResult } from "../../export/copy-model";
import type { GridContext } from "./seams";

export const missingOption = (option: string, value = `${option}()`) =>
  gridError("validation", `Pass \`${option}: ${value}\` to useGridApi or createGrid.`);

/** What a command does in a grid that was made without its option. */
export const refuses = (option: string, value?: string) => (): AdapterResult<never> =>
  err(missingOption(option, value));

/**
 * As `refuses`, and says it on the console, once per grid and option: for readers, which answer
 * nothing, and for commands whose result is seldom read.
 */
export const warnsMissing =
  ({ diagnostics }: Pick<GridContext<unknown>, "diagnostics">, option: string, value?: string) =>
  (): AdapterResult<never> => {
    const error = missingOption(option, value);
    diagnostics.warn({ kind: "option-missing", option, message: error.message });
    return err(error);
  };

/** `copyCells` without the `copier` option. `_isOff`: Ctrl+C copies the text on screen instead. */
export const noCopyCells = /* @__PURE__ */ Object.assign(
  async (): Promise<CopyCellsResult> => ({
    outcome: "failed",
    cells: 0,
    rows: 0,
    skippedRows: 0,
    error: missingOption("copier", "cellCopy()"),
  }),
  { _isOff: true as const },
);
