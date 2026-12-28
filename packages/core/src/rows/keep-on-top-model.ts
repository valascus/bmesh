/**
 * Keep-on-top rows as an option (master plan §7.11, §8.12.7): what `createGrid({ keepOnTop })` receives
 * and the methods it adds. A grid without the option bundles none of it.
 */
import type { AdapterResult } from "../adapter/errors";
import { refuses } from "../grid/internal/missing-option";
import type { ChildRowsModel } from "./child-rows-model";

export interface KeepOnTopApi<TRow> {
  /**
   * Shows rows above the list, outside its sort and filter: created rows, as objects, or loaded rows by
   * id. The newest are first. They are ordinary rows, and each shows once: its own place in the list is
   * left out. A live change or delete of one is applied. They stay until the next sort, filter, search,
   * params, `groupBy`, `refresh()` or `setAdapter`; a refresh lets them go when its first rows land. At
   * most 500: the oldest go first. An error while the view is grouped, or for an id that is not loaded.
   */
  keepOnTop(rows: readonly (string | TRow)[]): AdapterResult<void>;
  /** Puts the rows back to their own place in the list. */
  releaseKeepOnTop(): AdapterResult<void>;
  /** The rows on top, in the order they show. The same array until it changes. */
  getKeepOnTopIds(): readonly string[];
}

/** What the packages of bmesh ask of these rows. With the option only. */
export interface InternalKeepOnTopApi {
  /**
   * Rows are being created: until the returned function is called, live changes and deletes of
   * rows that the grid does not have are kept, because the answer may be older than they are.
   */
  _awaitRows(): () => void;
  /** How many of these rows the query leaves out; undefined when nobody can say. */
  _countHidden(ids: readonly string[], signal: AbortSignal): Promise<number | undefined>;
  /** A row on top may have a place in the list that is not loaded: `aria-rowcount` is unknown. */
  _hasUnplacedRows(): boolean;
}

/** The keep-on-top rows of a grid; made by `keepOnTop()`. */
export interface KeepOnTopModel {
  /** @internal The same seam as the child rows, which stay as they are under it. */
  over(childRows: ChildRowsModel | undefined): ChildRowsModel;
}

const refused = /* @__PURE__ */ refuses("keepOnTop");
const NO_IDS: readonly string[] = [];

/** The methods of a grid without the option. */
export const noKeepOnTopApi: KeepOnTopApi<never> = {
  keepOnTop: refused,
  releaseKeepOnTop: refused,
  getKeepOnTopIds: () => NO_IDS,
};
