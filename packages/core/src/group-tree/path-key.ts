// Group path keys (master plan §7.2). Created by phase P5 (selection) ahead of P4; P4 extends
// this file with the group tree itself.

/**
 * One level of a group path. `value` is normalised by the adapter to the column data type; it is
 * never a wire-stringified form (master plan §7.2).
 */
export interface GroupKey {
  /** Group-by field id. */
  readonly field: string;
  /** Normalised group value: string, number (incl. `NaN`), boolean, bigint, `Date`, `null`, ... */
  readonly value: unknown;
}

/** Root-to-leaf list of group keys. The empty path is the root (master plan §7.2). */
export type GroupPath = readonly GroupKey[];

/**
 * Injective, string-encoded {@link GroupPath} (master plan §7.2). Keeps `null`, `""`, `"null"`,
 * `NaN`, numbers vs numeric strings and the empty Guid distinct; stable across refreshes. A key is a
 * string prefix of another key exactly when its path is an ancestor-or-self path, so ancestry is a
 * `startsWith` test (see {@link isAncestorKey}).
 */
export type PathKey = string & { readonly __pathKey: unique symbol };

/** The root path key (empty path). Selection never stores a rule at the root: select-all is `base: "all"`. */
export const ROOT_PATH_KEY = "" as PathKey;

/** The path of a scope of blocks, which has a name for the root. */
export const pathOf = (scope: string): PathKey => (scope === "root" ? "" : scope) as PathKey;
/** The scope of a path; a scope is its own. */
export const scopeOf = <TScope extends string>(path: TScope): TScope | "root" => path || "root";

// Encoding. Each level is `<field>=<tag><payload>/`, where `\`, `/` and `=` inside the field and the
// payload are escaped with `\`. Tags: n null, u undefined, s string, d number, t true, f false,
// i bigint, D Date (ISO 8601, or "NaN" for an invalid date), j any other value (JSON).
// Because `/` only ever terminates a level when unescaped and parsing is left to right, a key that
// is a string prefix of another key always ends on a level boundary of the longer key.

const escapePart = (text: string): string => text.replace(/[\\/=]/g, (ch) => `\\${ch}`);

const encodeValue = (value: unknown): string => {
  if (value === null) return "n";
  if (value === undefined) return "u";
  switch (typeof value) {
    case "string":
      return `s${escapePart(value)}`;
    case "number":
      return `d${Object.is(value, -0) ? "-0" : String(value)}`;
    case "boolean":
      return value ? "t" : "f";
    case "bigint":
      return `i${value.toString()}`;
    default:
      break;
  }
  if (value instanceof Date) {
    return `D${Number.isNaN(value.getTime()) ? "NaN" : value.toISOString()}`;
  }
  return `j${escapePart(JSON.stringify(value) ?? "null")}`;
};

const decodeValue = (tagged: string): unknown => {
  const tag = tagged.charAt(0);
  const payload = tagged.slice(1);
  switch (tag) {
    case "n":
      return null;
    case "u":
      return undefined;
    case "s":
      return payload;
    case "d":
      return payload === "-0" ? -0 : Number(payload);
    case "t":
      return true;
    case "f":
      return false;
    case "i":
      return BigInt(payload);
    case "D":
      return new Date(payload === "NaN" ? Number.NaN : payload);
    case "j":
      return JSON.parse(payload) as unknown;
    default:
      throw new Error(`Invalid path key value tag "${tag}".`);
  }
};

/**
 * Encodes a group path into its {@link PathKey} (master plan §7.2). Injective: distinct paths give
 * distinct keys. Values that are neither primitives nor dates are encoded as JSON (a structural
 * round trip).
 */
export const encodePathKey = (path: GroupPath): PathKey => {
  let key = "";
  for (const part of path) {
    key += `${escapePart(part.field)}=${encodeValue(part.value)}/`;
  }
  return key as PathKey;
};

/**
 * Decodes a {@link PathKey} back into its group path (master plan §7.2). Round trip:
 * `decodePathKey(encodePathKey(p))` equals `p` (`NaN` stays `NaN`, `-0` stays `-0`, dates compare by
 * time). Throws on a string that no `encodePathKey` call produced.
 */
export const decodePathKey = (key: PathKey): GroupPath => {
  const path: GroupKey[] = [];
  let field: string | undefined;
  let buffer = "";
  for (let i = 0; i < key.length; i += 1) {
    const ch = key.charAt(i);
    if (ch === "\\") {
      buffer += key.charAt(i + 1);
      i += 1;
    } else if (ch === "=" && field === undefined) {
      field = buffer;
      buffer = "";
    } else if (ch === "/") {
      if (field === undefined) throw new Error(`Invalid path key "${key}".`);
      path.push({ field, value: decodeValue(buffer) });
      field = undefined;
      buffer = "";
    } else {
      buffer += ch;
    }
  }
  if (field !== undefined || buffer !== "") throw new Error(`Invalid path key "${key}".`);
  return path;
};

/** Which group of its list a group row is: the last part of its path. Its own `key` is what the user sees. */
export const ownKeyOf = (group: {
  readonly field: unknown;
  readonly key: unknown;
  readonly path: readonly { readonly field: unknown; readonly key: unknown }[];
}): unknown => {
  const own = group.path.at(-1);
  return own && own.field === group.field ? own.key : group.key;
};

/** The key of a group row. */
export const pathKeyOf = (group: {
  readonly path: readonly { readonly field: unknown; readonly key: unknown }[];
}): PathKey =>
  encodePathKey(group.path.map((part) => ({ field: String(part.field), value: part.key })));

/** True iff `ancestor` is a strict ancestor of `descendant` (master plan §7.2). The root is an ancestor of every non-root key. */
export const isAncestorKey = (ancestor: PathKey, descendant: PathKey): boolean =>
  descendant.length > ancestor.length && descendant.startsWith(ancestor);

/** True iff `ancestor` equals `descendant` or is a strict ancestor of it. */
export const isSameOrAncestorKey = (ancestor: PathKey, descendant: PathKey): boolean =>
  descendant.startsWith(ancestor);

/**
 * The ancestor-or-self keys of `key`, deepest first, ending with the root key. Works on the
 * encoded string (no decoding): it splits at unescaped level terminators.
 */
export const ancestorOrSelfKeys = (key: PathKey): PathKey[] => {
  const ends: number[] = [];
  for (let i = 0; i < key.length; i += 1) {
    const ch = key.charAt(i);
    if (ch === "\\") i += 1;
    else if (ch === "/") ends.push(i + 1);
  }
  const out: PathKey[] = [];
  for (let j = ends.length - 1; j >= 0; j -= 1) out.push(key.slice(0, ends[j]) as PathKey);
  out.push(ROOT_PATH_KEY);
  return out;
};

/** The parent key of `key`; the root's parent is `undefined`. */
export const parentPathKey = (key: PathKey): PathKey | undefined =>
  key === ROOT_PATH_KEY ? undefined : ancestorOrSelfKeys(key)[1];

/** Number of levels in `key` (the root has depth 0). */
export const pathKeyDepth = (key: PathKey): number => ancestorOrSelfKeys(key).length - 1;
