import { err, gridError, type AdapterResult } from "../../adapter/errors";
import type { GridContext } from "./seams";

declare const process: { readonly env: Record<string, string | undefined> };

/** What the methods of an opt-in feature do in a grid that was created without its option. */
export const missingOption = (
  { diagnostics }: Pick<GridContext<unknown>, "diagnostics">,
  option: string,
) => {
  const message = `Pass \`${option}: ${option === "live" ? "deferredLive" : option}()\` to createGrid.`;
  return {
    refused: <T>(): AdapterResult<T> => err(gridError("validation", message)),
    /** For methods that return no result: a warning in development. */
    warn(): undefined {
      if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
        diagnostics.warn({ kind: "option-missing", option, message });
      }
    },
  };
};
