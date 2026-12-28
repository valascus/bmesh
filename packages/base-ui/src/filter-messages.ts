import { shellMessages } from "@bmesh/core/internal";

const FILTER_MESSAGE_KEYS = [
  "toolbar.label",
  "filter.op.eq",
  "filter.op.neq",
  "filter.op.gt",
  "filter.op.gte",
  "filter.op.lt",
  "filter.op.lte",
  "filter.op.contains",
  "filter.op.startsWith",
  "filter.op.endsWith",
  "filter.op.between",
  "filter.op.in",
  "filter.op.notIn",
  "filter.op.isNull",
  "filter.op.isNotNull",
  "filter.clearAll",
  "filter.apply",
  "filter.cancel",
  "filter.placeholder.text",
  "filter.placeholder.number",
  "filter.placeholder.date",
  "filter.chip.removeLabel",
  "column.groupBy",
  "column.ungroup",
] as const;

type FilterMessageKey = (typeof FILTER_MESSAGE_KEYS)[number];

/** For an app that reads the messages itself. */
export const defaultFilterMessages = /* @__PURE__ */ Object.fromEntries(
  /* @__PURE__ */ FILTER_MESSAGE_KEYS.map((key) => {
    const value = shellMessages[key];
    if (typeof value !== "string") throw new Error(`Expected string message for ${key}`);
    return [key, value] as const;
  }),
) as Record<FilterMessageKey, string>;
