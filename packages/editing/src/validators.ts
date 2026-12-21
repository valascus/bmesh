import { editingMessage, type EditingMessageOptions } from "./messages";

/** A commit-time validator: the error message, or undefined when the value is acceptable (or empty). */
export type CellValidator = (value: unknown) => string | undefined;

const WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];
const DECIMAL = /^-?(\d*)(?:\.(\d*))?$/;

/**
 * Money and number cells: at most `places` fractional digits (R-PRO-07). Use the currency's scale,
 * for example `decimalPlaces(currencyScale("GBP"))`. Two places says "Enter a number with up to two
 * decimal places", zero says "Enter a whole number" (JPY), and a value that is not a decimal says
 * "Enter a valid number". Empty values (null, undefined, "") pass: requiredness is separate.
 */
export const decimalPlaces = (places: number, options?: EditingMessageOptions): CellValidator => {
  const max = Number.isFinite(places) ? Math.max(0, Math.floor(places)) : 2;
  return (value) => {
    if (value === null || value === undefined || value === "") return undefined;
    const text = typeof value === "number" ? String(value) : value;
    const match = typeof text === "string" ? DECIMAL.exec(text.trim()) : null;
    if (!match || (match[1] === "" && (match[2] ?? "") === "")) {
      return editingMessage("editing.invalidNumber", {}, options);
    }
    if ((match[2] ?? "").length <= max) return undefined;
    if (max === 0) return editingMessage("editing.wholeNumber", {}, options);
    return editingMessage("editing.decimalPlaces", { places: WORDS[max] ?? max }, options, max);
  };
};

/** Text cells: at most `max` characters, "Use 120 characters or fewer" (R-PRO-07). Non-strings pass. */
export const maxLength = (max: number, options?: EditingMessageOptions): CellValidator => {
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  return (value) => {
    if (typeof value !== "string" || value.length <= limit) return undefined;
    return editingMessage("editing.maxLength", { max: limit }, options, limit);
  };
};
