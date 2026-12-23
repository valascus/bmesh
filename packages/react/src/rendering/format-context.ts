import type { BMeshMessages, FormatContext } from "@bmesh/core";
import { gridClockOf } from "../hooks/grid-options";

/** What a formatter or a format rule gets, from the grid's (optional) locale and messages, and its clock. */
export const formatContextOf = (
  input: {
    readonly locale?: string | undefined;
    readonly messages?: BMeshMessages | undefined;
  },
  api?: object,
): FormatContext => ({
  locale: input.locale ?? "en-US",
  messages: input.messages ?? {},
  now: () => gridClockOf(api).now(),
});
