import { invalid, ok, type AdapterResult } from "../adapter/errors";

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

/** Why a value cannot be in a key or in a saved state; `undefined` when it can. */
export const unserializable = (value: unknown): string | undefined => {
  const kind = typeof value;
  if (kind === "undefined") return "undefined is not serializable";
  if (kind === "function" || kind === "symbol" || kind === "bigint") {
    return `${kind}s are not serializable`;
  }
  if (kind !== "object" || value === null) return undefined;
  if (value instanceof Date) {
    return Number.isNaN(+value) ? "an invalid Date is not serializable" : undefined;
  }
  const isList = Array.isArray(value);
  if (!isList && !isPlainObject(value)) return "value is not serializable";
  for (const item of isList ? value : Object.values(value)) {
    const problem = unserializable(item);
    if (problem) return problem;
  }
  return undefined;
};

export const validateSerializableValue = (value: unknown): AdapterResult<void> => {
  const problem = unserializable(value);
  return problem ? invalid(problem) : ok(undefined);
};

export const canonicalRepr = (value: unknown): string => {
  if (typeof value === "number") {
    if (Number.isNaN(value)) {
      return "N";
    }
    if (value === Infinity) {
      return "I";
    }
    if (value === -Infinity) {
      return "-I";
    }
    return String(value);
  }
  if (value instanceof Date) {
    return `D:${value.toISOString()}`;
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalRepr).join(",")}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalRepr(value[k])}`).join(",")}}`;
  }
  // null, a text or a boolean; `validateSerializableValue` has refused everything else.
  return JSON.stringify(value);
};
