import { type AdapterResult, err, gridError, ok } from "../adapter/errors";
import { EMPTY_SELECTION_STATE } from "../selection/sel";
import type { NormalizedColumn } from "./column-overlay";
import type { GridState, PersistedGridState } from "./grid-state";
import { validateSerializableValue } from "./query-key";

/** Max serialized length accepted by deserializeState (chars). */
export const MAX_SERIALIZED_STATE_LENGTH = 64 * 1024;

export type StateFieldKey =
  | "columns"
  | "sort"
  | "filter"
  | "columnFilters"
  | "groupBy"
  | "aggregations"
  | "expandedGroups"
  | "expansionDefaults"
  | "collapsedGroups"
  | "expandedDetail"
  | "selection";

const ALL_STATE_FIELDS: readonly StateFieldKey[] = [
  "columns",
  "sort",
  "filter",
  "columnFilters",
  "groupBy",
  "aggregations",
  "expandedGroups",
  "expansionDefaults",
  "collapsedGroups",
  "expandedDetail",
  "selection",
];

/** Default projection: the view subset, excluding `selection` and `expandedDetail`. */
export const DEFAULT_STATE_PROJECTION: readonly StateFieldKey[] =
  /* @__PURE__ */ ALL_STATE_FIELDS.filter((key) => key !== "selection" && key !== "expandedDetail");

export interface SerializeStateOptions {
  /** Field keys to include. When set, only these top-level keys are serialized. */
  include?: readonly StateFieldKey[];
  /** Field keys to exclude. Applied after `include`. */
  exclude?: readonly StateFieldKey[];
}

const projectState = <TRow>(
  state: GridState<TRow>,
  opts: SerializeStateOptions | undefined,
): Partial<GridState<TRow>> & { version: 3 } => {
  const included = new Set<StateFieldKey>(opts?.include ?? DEFAULT_STATE_PROJECTION);
  for (const key of opts?.exclude ?? []) included.delete(key);
  const out: Partial<GridState<TRow>> & { version: 3 } = { version: 3 };
  for (const key of ALL_STATE_FIELDS) {
    if (!included.has(key)) continue;
    if (!(key in state)) continue;
    const value = (state as unknown as Record<string, unknown>)[key];
    if (value === undefined) continue;
    (out as unknown as Record<string, unknown>)[key] = value;
  }
  return out;
};

const DATE_TAG = "$bmeshDate";
const BIGINT_TAG = "$bmeshBigInt";

const replacer = (_key: string, value: unknown): unknown => {
  if (typeof value === "bigint") {
    return { [BIGINT_TAG]: value.toString() };
  }
  return value;
};

// JSON.stringify calls toJSON on Date before the replacer sees it, so tag Dates
// by walking the value first.
const tagSpecialValues = (value: unknown): unknown => {
  if (value instanceof Date) {
    return { [DATE_TAG]: value.toISOString() };
  }
  if (typeof value === "bigint") {
    return { [BIGINT_TAG]: value.toString() };
  }
  if (Array.isArray(value)) {
    return value.map(tagSpecialValues);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = tagSpecialValues(v);
    }
    return out;
  }
  return value;
};

// Revive Date / bigint envelopes. An object is only treated as a tag when it has
// EXACTLY ONE own key equal to the tag — otherwise a user value such as
// `{ $bmeshDate: "x", label: 1 }` would be silently corrupted. May throw (e.g.
// `BigInt("not-a-number")`); callers run it inside a try/catch.
const reviveSpecialValues = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(reviveSpecialValues);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1) {
      if (typeof record[DATE_TAG] === "string") {
        return new Date(record[DATE_TAG]);
      }
      if (typeof record[BIGINT_TAG] === "string") {
        return BigInt(record[BIGINT_TAG]);
      }
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      out[k] = reviveSpecialValues(v);
    }
    return out;
  }
  return value;
};

const toBase64Url = (json: string): string => {
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

const fromBase64Url = (value: string): AdapterResult<string> => {
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return ok(new TextDecoder().decode(bytes));
  } catch (cause) {
    return err(gridError("validation", "Not valid base64url.", cause));
  }
};

export const serializeState = <TRow>(
  state: GridState<TRow>,
  opts?: SerializeStateOptions,
): string => {
  const projected = projectState(state, opts);
  const tagged = tagSpecialValues(projected);
  // tagSpecialValues already converted the contract's only non-plain values (Date, bigint)
  // into plain `{ $bmeshDate }` / `{ $bmeshBigInt }` envelopes, so anything still rejected
  // here (function, symbol, undefined) is a genuinely non-serializable value smuggled into a
  // filter/value. Fail loudly with a typed error rather than emitting silently-dropped output.
  const valid = validateSerializableValue(tagged);
  if (!valid.ok) throw valid.error;
  return toBase64Url(JSON.stringify(tagged, replacer));
};

export const deserializeState = <TRow>(
  serialized: string,
): AdapterResult<PersistedGridState<TRow>> => {
  if (serialized.length > MAX_SERIALIZED_STATE_LENGTH) {
    return err(gridError("validation", "Serialized state exceeds maximum length."));
  }
  const decoded = fromBase64Url(serialized);
  if (!decoded.ok) return decoded;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded.value);
  } catch (cause) {
    return err(gridError("validation", "Serialized state is not valid JSON.", cause));
  }
  // reviveSpecialValues can throw on a malformed envelope (e.g. BigInt("not-a-number"));
  // keep it inside a try so deserializeState honors its never-throw contract.
  let revived: { version?: unknown };
  try {
    revived = reviveSpecialValues(parsed) as { version?: unknown };
  } catch (cause) {
    return err(gridError("validation", "Serialized state has a malformed value envelope.", cause));
  }
  if (revived.version !== 1 && revived.version !== 2 && revived.version !== 3) {
    return err(gridError("validation", "Serialized state has an unknown version."));
  }
  return ok(revived as PersistedGridState<TRow>);
};

export const getDefaultState = <TRow>(
  columns: readonly NormalizedColumn<TRow>[],
): GridState<TRow> => ({
  version: 3,
  columns: {
    order: columns.map((c) => c.id),
    widths: {},
    hidden: [],
    pinned: {},
  },
  sort: [],
  expandedGroups: [],
  expandedDetail: [],
  selection: EMPTY_SELECTION_STATE,
});

/** Structural equality of plain values, where the only non-plain ones are Date and bigint. */
export const deepValueEquals = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b) || a === b) return true;
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (typeof a === "bigint" || typeof b === "bigint") {
    return a === b;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, index) => deepValueEquals(item, b[index]));
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((key) =>
      deepValueEquals((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    );
  }
  return false;
};

// Compare two string arrays order-insensitively (as sets). Used for set-like state
// fields whose order is not semantically meaningful (a reorder must not trigger a URL write).
const stringSetEquals = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  if (setB.size !== new Set(a).size) return false;
  return a.every((item) => setB.has(item));
};

// Strip the set-like fields so the remaining structure can be compared order-sensitively
// via deepValueEquals, then compare those fields separately as sets.
const withoutSetLikeFields = <TRow>(state: GridState<TRow>): Record<string, unknown> => {
  const { columns, expandedGroups: _eg, expandedDetail: _ed, ...rest } = state;
  const { hidden: _hidden, ...columnsRest } = columns;
  return { ...rest, columns: columnsRest };
};

export const stateEquals = <TRow>(a: GridState<TRow>, b: GridState<TRow>): boolean => {
  if (!stringSetEquals(a.columns.hidden, b.columns.hidden)) return false;
  if (!stringSetEquals(a.expandedGroups, b.expandedGroups)) return false;
  if (!stringSetEquals(a.expandedDetail, b.expandedDetail)) return false;
  return deepValueEquals(withoutSetLikeFields(a), withoutSetLikeFields(b));
};
