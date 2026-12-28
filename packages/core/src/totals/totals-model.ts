/**
 * Totals as an option (master plan §7.10, §8.6, D-20): what `createGrid({ totals })` receives and what
 * it asks of the rest of the grid. A grid without the option bundles only this file.
 */
import type { TotalCountPrecision } from "../adapter/capabilities";
import type { AdapterResult, GridError } from "../adapter/errors";
import type { AggregateValue } from "../aggregates/aggregates";
import type { GridFetchScheduler } from "../fetch/fetch-scheduler";
import type { GridContext, GridStore, QueryController } from "../grid/internal/seams";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import type { InternalGridApi } from "../grid/internal-grid-api";
import { refuses } from "../grid/internal/missing-option";
import type { LivePatch } from "../live/patch";

export interface TotalsSpec {
  /** The columns to sum, by id. A hidden one is summed too, so showing it asks for nothing. */
  readonly columns: readonly string[];
  /**
   * One total per value of this field, for example `"currency"`; amounts of different currencies are
   * never added. With a list, one per combination: put the currency last, it decides the decimals.
   */
  readonly by?: string | readonly string[];
  /** The same sums in the group rows of a grouped view. Default true. */
  readonly groupSubtotals?: boolean;
}

/** `GridSnapshot.totals`. */
export interface TotalsState {
  /**
   * `ready`: `values` are the sums of the rows on screen, as far as the grid can know. `loading`: they
   * may not be; show them dimmed. `unavailable`: there are no totals of the list on screen (the adapter
   * cannot sum these columns, live changes wait that its answer may contain, or it counts other rows).
   * `idle`: none are asked for.
   */
  readonly status: "idle" | "loading" | "ready" | "unavailable" | "error";
  /** The columns that are summed. */
  readonly columns: readonly string[];
  /** By column id, over all rows that match the query. A column the adapter left out is missing. */
  readonly values: Readonly<Record<string, AggregateValue>>;
  /** How many rows were summed, as the adapter counts them. */
  readonly count: number | undefined;
  readonly countPrecision: TotalCountPrecision;
  /** The query (without its order and groups) that `values` belong to. */
  readonly queryKey: string;
  readonly error?: GridError | undefined;
}

export interface TotalsApi {
  /**
   * Sums other columns; `undefined` for none. The same ones again are no change. An error without the
   * `totals` option.
   */
  setTotals(
    spec: TotalsSpec | undefined,
    /** @internal The option of a framework shell: it is the only writer from then on. */
    byOption?: boolean,
  ): AdapterResult<void>;
}

/**
 * The modules that the totals listen to. They stand in front of the methods named here, which the grid
 * calls late-bound, so that a grid without totals has no hooks.
 */
export interface TotalsDeps<TRow> {
  readonly api: InternalGridApi<TRow>;
  readonly ctx: GridContext<TRow>;
  readonly store: GridStore<TRow>;
  readonly fetch: Pick<GridFetchScheduler<TRow>, "aux" | "blockCache" | "isOutdated">;
  readonly groupTree: Pick<GroupTreeController<TRow>, "tree">;
  readonly query: Pick<QueryController<TRow>, "committed" | "isGrouped" | "rowKey"> & {
    /** Gets the subtotals of a grouped view. */
    toQuery: QueryController<TRow>["toQuery"];
    /** Their fields change the groups too. */
    names: QueryController<TRow>["names"];
    /** Asked with every push, an empty one too. */
    shows: QueryController<TRow>["shows"];
  };
  /** What the selection hears is what may change a sum. */
  readonly selection: {
    announced(patch?: LivePatch<TRow>, waits?: boolean): void;
    countsStale(heard?: boolean): void;
    start(): void;
    halt(): void;
  };
}

/** The value of the `totals` option; made by `totals()`. */
export interface TotalsModel {
  readonly spec: TotalsSpec | undefined;
  /** @internal */
  create<TRow>(deps: TotalsDeps<TRow>): void;
}

/** The methods of a grid without the option. */
export const noTotalsApi: TotalsApi = { setTotals: /* @__PURE__ */ refuses("totals") };
