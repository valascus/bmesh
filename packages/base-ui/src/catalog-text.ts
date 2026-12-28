import { shellMessages, type ShellMessageKey } from "@bmesh/core/internal";

/** The `(key, fallback)` reader the react package hands to slot contexts. */
export type CatalogReader = (key: string, fallback: string) => string;

/**
 * Read a catalog message through a slot-context reader (grid `messages` override first, core English
 * default second) and fill its `{name}` placeholders. For non-plural keys only: a variant record
 * flattens to its `other` form here.
 */
export const catalogText = (
  reader: CatalogReader,
  key: ShellMessageKey,
  params: Readonly<Record<string, string | number>> = {},
): string => {
  const fallback = shellMessages[key];
  const text = reader(key, typeof fallback === "string" ? fallback : fallback.other);
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
};
