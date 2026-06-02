/**
 * Escape a value for safe interpolation into a CSS attribute selector. Falls back to the raw value
 * when `CSS.escape` is unavailable (e.g. very old environments), matching prior local behavior.
 */
export const cssEscape = (value: string): string => globalThis.CSS?.escape?.(value) ?? value;
