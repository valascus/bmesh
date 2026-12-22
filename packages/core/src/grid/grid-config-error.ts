import type { AdapterResult, GridError } from "../adapter/errors";

/** Thrown by `createGrid` for invalid options or an invalid initial state. */
export class GridConfigError extends Error {
  override readonly name = "GridConfigError";
  readonly gridError: GridError;
  constructor(gridError_: GridError) {
    super(gridError_.message);
    this.gridError = gridError_;
  }
}

/** The value of a result that a grid cannot be made without. */
export const valueOrThrow = <T>(result: AdapterResult<T>): T => {
  if (!result.ok) throw new GridConfigError(result.error);
  return result.value;
};
