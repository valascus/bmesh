import type { GridError } from "../adapter/errors";

/** Thrown by `createGrid` for invalid options or an invalid initial state. */
export class GridConfigError extends Error {
  override readonly name = "GridConfigError";
  readonly gridError: GridError;
  constructor(gridError_: GridError) {
    super(gridError_.message);
    this.gridError = gridError_;
  }
}
