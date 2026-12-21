import { resolveMessage, type BMeshMessageKey, type BMeshMessages } from "@bmesh/core";

export interface EditingMessageOptions {
  /** Catalog overrides; keys that are absent fall back to the core English defaults. */
  readonly messages?: BMeshMessages;
  /** BCP 47 locale used to pick the plural variant. Default "en-GB". */
  readonly locale?: string;
}

const EMPTY: BMeshMessages = {};

/** Resolves a catalog message (plural variant picked by `count`) and fills its `{name}` placeholders. */
export const editingMessage = (
  key: BMeshMessageKey,
  vars: Readonly<Record<string, string | number>>,
  options?: EditingMessageOptions,
  count?: number,
): string => {
  let locale = options?.locale ?? "en-GB";
  let text: string;
  try {
    text = resolveMessage(options?.messages ?? EMPTY, key, locale, count);
  } catch {
    locale = "en-GB";
    text = resolveMessage(EMPTY, key, locale, count);
  }
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = vars[name];
    return value === undefined ? whole : String(value);
  });
};
