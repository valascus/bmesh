import { err, gridError, type AdapterResult } from "../../adapter/errors";
import type { GridContext } from "./seams";

declare const process: { readonly env: Record<string, string | undefined> };

export const missingOption = (option: string, model = option) =>
  gridError("validation", `Pass \`${option}: ${model}()\` to createGrid.`);

/** What a method that returns a result does in a grid that was created without its option. */
export const refuses = (option: string, model?: string) => (): AdapterResult<never> =>
  err(missingOption(option, model));

/** For methods that return no result: a warning in development. */
export const warnsMissing =
  ({ diagnostics }: Pick<GridContext<unknown>, "diagnostics">, option: string, model?: string) =>
  (): undefined => {
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      const { message } = missingOption(option, model);
      diagnostics.warn({ kind: "option-missing", option, message });
    }
  };
