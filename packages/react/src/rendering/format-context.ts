import type { BMeshMessages, FormatContext } from "@bmesh/core";

/** What a formatter or a format rule gets, from the grid's (optional) locale and messages. */
export const formatContextOf = (input: {
  readonly locale?: string | undefined;
  readonly messages?: BMeshMessages | undefined;
}): FormatContext => ({
  locale: input.locale ?? "en-US",
  messages: input.messages ?? {},
  now: () => Date.now(),
});
