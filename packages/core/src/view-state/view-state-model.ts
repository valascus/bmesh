/**
 * View state as an option (ADR-0023, amended 2026-12-22): what `createGrid({ viewState })` receives. A
 * grid without the option bundles only this file.
 */
import type { GridApi } from "../grid/grid-api";
import type { GridContext } from "../grid/internal/seams";
import { refuses, warnsMissing } from "../grid/internal/missing-option";
import type { ViewStateControllerDeps } from "./view-state-controller";

export type ViewStateApi<TRow> = Pick<
  GridApi<TRow>,
  | "getViewState"
  | "getDefaultViewState"
  | "applyViewState"
  | "resetViewState"
  | "subscribeViewState"
>;

/** The view state of a grid; made by `viewState()`. */
export interface ViewStateModel {
  /** The view that the grid opens with. */
  readonly initial?: unknown;
  /** @internal */
  create<TRow>(deps: ViewStateControllerDeps<TRow>): ViewStateApi<TRow>;
  /** @internal Applies `initial` before the grid starts: the first request has it. */
  open<TRow>(api: ViewStateApi<TRow>): void;
}

const refused = /* @__PURE__ */ refuses("viewState");

/** The methods of a grid without the option, in production too. */
export const noViewStateApi = (
  ctx: Pick<GridContext<unknown>, "diagnostics">,
): ViewStateApi<unknown> => {
  // Not an empty view: the app could save that over a real one.
  const say = warnsMissing(ctx, "viewState");
  const nothing = (): undefined => void say();
  return {
    applyViewState: refused,
    resetViewState: refused,
    getViewState: nothing,
    getDefaultViewState: nothing,
    subscribeViewState: () => {
      say();
      return () => {};
    },
  };
};
