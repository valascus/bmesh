import {
  cellEditingMessages,
  draftMessages,
  fieldMessages,
  rowEditingMessages,
  type BMeshMessages,
  type BMeshMessageValue,
} from "@bmesh/core";
import { resolverOf } from "@bmesh/core/internal";

export interface EditingMessageOptions {
  /** Catalog overrides; keys that are absent fall back to the core English defaults. */
  readonly messages?: BMeshMessages;
  /** BCP 47 locale used to pick the plural variant. Default "en-GB". */
  readonly locale?: string;
}

const EMPTY: BMeshMessages = {};

/** Resolves a message of `defaults` (plural variant picked by `count`) and fills its `{name}` placeholders. */
const messagesOf = <K extends string>(defaults: Readonly<Record<K, BMeshMessageValue>>) => {
  const resolve = resolverOf<K>(defaults);
  return (
    key: K,
    vars: Readonly<Record<string, string | number>>,
    options?: EditingMessageOptions,
    count?: number,
  ): string => {
    let locale = options?.locale ?? "en-GB";
    let text: string;
    try {
      text = resolve(options?.messages ?? EMPTY, key, locale, count);
    } catch {
      locale = "en-GB";
      text = resolve(EMPTY, key, locale, count);
    }
    return text.replace(/\{(\w+)\}/g, (whole, name: string) => {
      const value = vars[name];
      return value === undefined ? whole : String(value);
    });
  };
};

// One for each part, so that a page that only edits cells has no texts for new items in it.
/** What is said about a value. */
export const fieldMessage = /* @__PURE__ */ messagesOf(fieldMessages);
// `Object.assign`, not a spread: a bundler drops only a call that is marked as pure.
export const cellMessage = /* @__PURE__ */ messagesOf(
  /* @__PURE__ */ Object.assign({}, fieldMessages, cellEditingMessages),
);
export const draftMessage = /* @__PURE__ */ messagesOf(
  /* @__PURE__ */ Object.assign({}, fieldMessages, draftMessages),
);
/** What a paste says is among the texts of the new items. */
export const rowMessage = /* @__PURE__ */ messagesOf(
  /* @__PURE__ */ Object.assign({}, fieldMessages, draftMessages, rowEditingMessages),
);
