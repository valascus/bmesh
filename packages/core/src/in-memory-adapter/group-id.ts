import { groupKeyId } from "../grouping/group-rows";

/** One level of an id: `<field>:<type>:<text>`. A `|` in quotes does not end it. */
const PART = /([^:|]+):(\w+):?((?:"(?:[^"\\]|\\.)*"|[^|"])*)/g;

/**
 * The id of a group of rows in memory as it is written now. Until 2026-12-28 it had the value of the first
 * row, now it has the key: an app may have saved such an id, or have it in its code. An id that is not one
 * of them, or that says a symbol, comes back as it is.
 */
export const readGroupId = (
  id: string,
  keyOf: (field: string, value: unknown) => unknown,
): string => {
  if (!id.startsWith("group:")) return id;
  const read = (_: string, field: string, type: string, text: string): string => {
    let value: unknown;
    if (type === "date") value = new Date(text);
    else if (type === "bigint") value = text;
    else if (text === "NaN") value = Number.NaN;
    else if (type !== "undefined") value = JSON.parse(text);
    return `${field}:${groupKeyId(keyOf(field, value))}`;
  };
  try {
    return `group:${id.slice(6).replace(PART, read)}`;
  } catch {
    return id;
  }
};
