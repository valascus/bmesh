import { type AdapterResult, err, gridError, ok } from "../adapter/errors";
import type { ColumnFilterModel } from "../filtering/column-filter-model";
import type { ExpansionDefault } from "../group-tree/group-tree";
import {
  type ColumnWidth,
  type DroppedRef,
  VIEW_FACETS,
  type ViewFacet,
  type ViewState,
} from "./view-state";

/** Version prefix of the view token grammar. */
const TOKEN_VERSION = "t1";
/** Version prefix of the composed page string. */
const PAGE_VERSION = "v1";

/** A token longer than this (64 KiB, in UTF-16 code units) is rejected by `decodeViewToken`. */
export const VIEW_TOKEN_MAX_LENGTH = 64 * 1024;
/** A page string longer than this is rejected by `parseViewString`. */
export const VIEW_STRING_MAX_LENGTH = 4 * VIEW_TOKEN_MAX_LENGTH;

// ─── Escaping ──────────────────────────────────────────────────────────────────

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const PLAIN_ID = /^[A-Za-z0-9_-]+$/;

/**
 * `encodeURIComponent(s)` with `!` escaped too, so `!` (the page separator) never appears in a
 * token. Lone surrogates become U+FFFD instead of throwing a `URIError`.
 */
const tokEnc = (s: string): string =>
  encodeURIComponent(s.replace(LONE_SURROGATE, "\uFFFD")).replace(/!/g, "%21");

const hex = (c: string): string =>
  `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;

/**
 * A column id: `[A-Za-z0-9_-]+` stays as is; anything else is percent-encoded, including `.`
 * (the `id.suffix` separator) and the characters `encodeURIComponent` leaves alone (`~ * ' ( )`).
 */
const encId = (id: string): string =>
  PLAIN_ID.test(id) ? id : tokEnc(id).replace(/[.~*'()]/g, hex);

/** Percent-decode; `undefined` on a malformed escape (never throws). */
const tokDec = (s: string): string | undefined => {
  try {
    return decodeURIComponent(s);
  } catch {
    return undefined;
  }
};

// ─── Encode ────────────────────────────────────────────────────────────────────

const DECIMAL = /^-?\d+(\.\d+)?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UNSIGNED_INT = /^\d+$/;

const isFilled = (o: object | undefined): boolean => o !== undefined && Object.keys(o).length > 0;

const decimalOf = (v: unknown): string | undefined => {
  if (typeof v === "number")
    return Number.isFinite(v) && DECIMAL.test(String(v)) ? String(v) : undefined;
  return typeof v === "string" && DECIMAL.test(v) ? v : undefined;
};

const dateOf = (v: unknown): string | undefined =>
  typeof v === "string" && ISO_DATE.test(v) ? v : undefined;

/** The token form of a column filter, or `undefined` when the grammar cannot carry it. */
const encodeFilter = (id: string, model: ColumnFilterModel): string | undefined => {
  const eid = encId(id);
  switch (model.op) {
    case "contains":
      return typeof model.value === "string" && model.value !== ""
        ? `${eid}~${tokEnc(model.value)}`
        : undefined;
    case "in": {
      const { values } = model;
      if (values.length === 0 || (values.length === 1 && String(values[0]) === ""))
        return undefined;
      return `${eid}:${values.map((v) => tokEnc(String(v))).join("|")}`;
    }
    case "between":
    case "gte":
    case "lte": {
      const lo =
        model.op === "lte" ? undefined : model.op === "between" ? model.value[0] : model.value;
      const hi =
        model.op === "gte" ? undefined : model.op === "between" ? model.value[1] : model.value;
      const dates = [lo, hi].map((v) => (v === undefined ? "" : dateOf(v)));
      if (dates.every((d) => d !== undefined)) return `${eid}@${dates[0]}_${dates[1]}`;
      const nums = [lo, hi].map((v) => (v === undefined ? "" : decimalOf(v)));
      if (nums.every((n) => n !== undefined)) return `${eid}>${nums[0]}<${nums[1]}`;
      return undefined;
    }
    default:
      return undefined;
  }
};

/** A positive pixel size as a whole number ('.' is the `id.px` separator), or `undefined`. */
const pxOf = (w: number): string | undefined => {
  const rounded = Math.round(w);
  return Number.isFinite(rounded) && rounded > 0 && rounded < 1e15 ? String(rounded) : undefined;
};

/**
 * Encode a view as a compact, human-readable, versioned string for one grid (grammar `t1`,
 * master plan §7.13):
 *
 * ```
 * t1;s=amount.d;f=status:open|pending,note~fx;h=notes;p=id.s;g=status.a;x=ce;o=id,amount,status;w=id.80,note.auto;d=32
 * ```
 *
 * Segments are `;`-joined after the `t1` version, each omitted when empty except `o=`:
 * `s=` sort, `f=` column filters (`~` text, `:` set joined by `|`, `>min<max` range, `@from_to`
 * dates), `h=` hidden, `p=` pinned (`s`/`e`), `g=` groupBy, `x=` expansion defaults (`c`/`e` per
 * level), `o=` order (always), `w=` widths (px or `auto`), `d=` row height. Plain ids
 * (`[A-Za-z0-9_-]+`) stay as is; every other id, `.` included, is percent-encoded, and values go
 * through `encodeURIComponent` plus `%21` for `!`, so no escaped part contains `; , . ! |` or a
 * filter delimiter.
 *
 * `omitted` lists the facets of `state` the token cannot carry: `filterSlots`, `computedColumns`
 * and `labels` when non-empty, `density` when it has more than `rowHeight`, and `filters` when a
 * column filter has no token form (only `contains`, `in`, and inclusive `between`/`gte`/`lte` on
 * decimals or ISO dates have one). A page must not offer the token as a share string while
 * `omitted` contains `filterSlots` or `computedColumns`. Never throws.
 */
export const encodeViewToken = (
  state: ViewState,
): { readonly token: string; readonly omitted: readonly ViewFacet[] } => {
  const omitted = new Set<ViewFacet>();
  const segments: string[] = [TOKEN_VERSION];

  const sort = state.sort.filter((s) => s.columnId !== "");
  if (sort.length > 0) {
    segments.push(
      `s=${sort.map((s) => `${encId(s.columnId)}.${s.direction === "asc" ? "a" : "d"}`).join(",")}`,
    );
  }

  const filters: string[] = [];
  for (const [id, model] of Object.entries(state.filters)) {
    const encoded = id === "" ? undefined : encodeFilter(id, model);
    if (encoded === undefined) omitted.add("filters");
    else filters.push(encoded);
  }
  if (filters.length > 0) segments.push(`f=${filters.join(",")}`);

  const hidden = state.columns.hidden.filter((id) => id !== "");
  if (hidden.length > 0) segments.push(`h=${hidden.map(encId).join(",")}`);

  const pinned = Object.entries(state.columns.pinned).filter(([id]) => id !== "");
  if (pinned.length > 0) {
    segments.push(
      `p=${pinned.map(([id, side]) => `${encId(id)}.${side === "start" ? "s" : "e"}`).join(",")}`,
    );
  }

  const groupBy = state.groupBy.filter((g) => g.columnId !== "");
  if (groupBy.length > 0) {
    segments.push(
      `g=${groupBy.map((g) => `${encId(g.columnId)}.${g.direction === "desc" ? "d" : "a"}`).join(",")}`,
    );
  }

  const expansion = state.expansionDefaults ?? [];
  if (expansion.length > 0)
    segments.push(`x=${expansion.map((d) => (d === "expanded" ? "e" : "c")).join("")}`);

  segments.push(
    `o=${state.columns.order
      .filter((id) => id !== "")
      .map(encId)
      .join(",")}`,
  );

  const widths: string[] = [];
  for (const [id, w] of Object.entries(state.columns.widths)) {
    if (id === "") continue;
    const px = w === "auto" ? "auto" : pxOf(w);
    if (px !== undefined) widths.push(`${encId(id)}.${px}`);
  }
  if (widths.length > 0) segments.push(`w=${widths.join(",")}`);

  const density = state.density;
  if (density) {
    const px = pxOf(density.rowHeight);
    if (px !== undefined) segments.push(`d=${px}`);
    if (density.headerHeight !== undefined || density.groupRowHeight !== undefined)
      omitted.add("density");
  }

  if (isFilled(state.columns.labels)) omitted.add("labels");
  if ((state.computedColumns?.length ?? 0) > 0) omitted.add("computedColumns");
  if (isFilled(state.filterSlots)) omitted.add("filterSlots");

  return { token: segments.join(";"), omitted: VIEW_FACETS.filter((f) => omitted.has(f)) };
};

// ─── Decode ────────────────────────────────────────────────────────────────────

/** What the page knows about its columns when it decodes a token. */
export interface ViewTokenContext {
  /** Schema column ids, in schema order. Anything else in a token is dropped. */
  readonly knownColumns: readonly string[];
  /** Columns that must stay visible: a token cannot hide them. */
  readonly lockVisible: ReadonlySet<string>;
  /** Minimum column width in px: a narrower width in a token is ignored. */
  readonly minWidth: number;
  /** Columns whose definition says `hidden`: a token that does not name one leaves it hidden. */
  readonly hidden?: readonly string[];
}

const malformed = (message: string): AdapterResult<never> =>
  err(gridError("validation", `Invalid view token: ${message}`));

type Items = string[];

const decodeIds = (items: Items): string[] | undefined => {
  const out: string[] = [];
  for (const item of items) {
    const id = tokDec(item);
    if (id === undefined || id === "") return undefined;
    out.push(id);
  }
  return out;
};

/** `id.<suffix>` items → `[id, suffix]`; `undefined` when an item is malformed. */
const decodeIdSuffix = (items: Items): [string, string][] | undefined => {
  const out: [string, string][] = [];
  for (const item of items) {
    const parts = item.split(".");
    if (parts.length !== 2) return undefined;
    const id = tokDec(parts[0] as string);
    if (id === undefined || id === "") return undefined;
    out.push([id, parts[1] as string]);
  }
  return out;
};

const decodeFilterItem = (item: string): [string, ColumnFilterModel] | undefined => {
  const m = /^([^~:>@]*)([~:>@])([\s\S]*)$/.exec(item);
  if (!m) return undefined;
  const id = tokDec(m[1] as string);
  if (id === undefined || id === "") return undefined;
  const rest = m[3] as string;
  switch (m[2]) {
    case "~": {
      const value = tokDec(rest);
      return value === undefined || value === "" ? undefined : [id, { op: "contains", value }];
    }
    case ":": {
      const values: string[] = [];
      for (const part of rest.split("|")) {
        const v = tokDec(part);
        if (v === undefined) return undefined;
        values.push(v);
      }
      return rest === "" ? undefined : [id, { op: "in", values }];
    }
    default: {
      const isDates = m[2] === "@";
      const sep = rest.indexOf(isDates ? "_" : "<");
      if (sep < 0) return undefined;
      const lo = rest.slice(0, sep);
      const hi = rest.slice(sep + 1);
      const valid = isDates ? ISO_DATE : DECIMAL;
      if ((lo !== "" && !valid.test(lo)) || (hi !== "" && !valid.test(hi))) return undefined;
      if (lo === "" && hi === "") return undefined;
      if (hi === "") return [id, { op: "gte", value: lo }];
      if (lo === "") return [id, { op: "lte", value: hi }];
      return [id, { op: "between", value: [lo, hi] }];
    }
  }
};

/**
 * Decode a `t1` view token for one grid. Never throws: a non-string, an over-long (> 64 KiB), an
 * unversioned or malformed token (including a malformed percent-escape) returns `err`.
 *
 * Unknown columns are dropped and listed in `dropped` (a dropped filter has `widensResult`); a
 * `h=` entry for a `lockVisible` column and a width below `minWidth` are ignored and listed in
 * `dropped` under the `hidden` / `widths` facet. Columns the token's `o=` omits are appended in
 * schema order. Unknown segment keys are ignored (forward compatibility); a repeated segment
 * keeps the last one. Decoded `in` values and range or date bounds are strings.
 */
export const decodeViewToken = (
  token: string,
  ctx: ViewTokenContext,
): AdapterResult<{ readonly state: ViewState; readonly dropped: readonly DroppedRef[] }> => {
  if (typeof token !== "string") return malformed("expected a string.");
  if (token.length > VIEW_TOKEN_MAX_LENGTH) return malformed("larger than 64 KiB.");
  try {
    return decodeToken(token.trim(), ctx);
  } catch (cause) {
    // Defensive: the decoder is written not to throw, but its contract is that it never does.
    return err(gridError("validation", "Invalid view token.", cause));
  }
};

const decodeToken = (
  token: string,
  ctx: ViewTokenContext,
): AdapterResult<{ readonly state: ViewState; readonly dropped: readonly DroppedRef[] }> => {
  const [version, ...rest] = token.split(";");
  if (version !== TOKEN_VERSION) {
    return malformed(`unsupported or missing version (expected "${TOKEN_VERSION}").`);
  }
  const known = new Set(ctx.knownColumns);
  const dropped: DroppedRef[] = [];
  const isKnown = (facet: ViewFacet, ref: string): boolean => {
    if (known.has(ref)) return true;
    dropped.push({ facet, ref, widensResult: facet === "filters" });
    return false;
  };

  const raw = new Map<string, string>();
  for (const segment of rest) {
    const eq = segment.indexOf("=");
    if (eq < 1) {
      if (segment === "") continue;
      return malformed(`segment "${segment.slice(0, 20)}" has no key.`);
    }
    raw.set(segment.slice(0, eq), segment.slice(eq + 1));
  }
  const items = (key: string): Items => (raw.get(key) ?? "").split(",").filter((i) => i !== "");

  // Order
  const orderIds = decodeIds(items("o"));
  if (!orderIds) return malformed("bad order segment.");
  const order: string[] = [];
  for (const id of orderIds) if (isKnown("order", id) && !order.includes(id)) order.push(id);
  for (const id of ctx.knownColumns) if (!order.includes(id)) order.push(id);

  // Sort
  const sortRaw = decodeIdSuffix(items("s"));
  if (!sortRaw) return malformed("bad sort segment.");
  const sort: { columnId: string; direction: "asc" | "desc" }[] = [];
  for (const [id, dir] of sortRaw) {
    if (dir !== "a" && dir !== "d") return malformed("bad sort direction.");
    if (isKnown("sort", id) && !sort.some((s) => s.columnId === id)) {
      sort.push({ columnId: id, direction: dir === "a" ? "asc" : "desc" });
    }
  }

  // Filters
  const filters: Record<string, ColumnFilterModel> = {};
  for (const item of items("f")) {
    const decoded = decodeFilterItem(item);
    if (!decoded) return malformed("bad filter segment.");
    if (isKnown("filters", decoded[0])) filters[decoded[0]] = decoded[1];
  }

  // Hidden: a lockVisible column is never hidden by a token.
  const hiddenIds = decodeIds(items("h"));
  if (!hiddenIds) return malformed("bad hidden segment.");
  const hidden = (ctx.hidden ?? []).filter(
    (id) => known.has(id) && !orderIds.includes(id) && !hiddenIds.includes(id),
  );
  for (const id of hiddenIds) {
    if (!isKnown("hidden", id) || hidden.includes(id)) continue;
    if (ctx.lockVisible.has(id)) dropped.push({ facet: "hidden", ref: id, widensResult: false });
    else hidden.push(id);
  }

  // Pinned
  const pinnedRaw = decodeIdSuffix(items("p"));
  if (!pinnedRaw) return malformed("bad pinned segment.");
  const pinned: Record<string, "start" | "end"> = {};
  for (const [id, side] of pinnedRaw) {
    if (side !== "s" && side !== "e") return malformed("bad pinned side.");
    if (isKnown("pinned", id)) pinned[id] = side === "s" ? "start" : "end";
  }

  // GroupBy
  const groupRaw = decodeIdSuffix(items("g"));
  if (!groupRaw) return malformed("bad groupBy segment.");
  const groupBy: { columnId: string; direction: "asc" | "desc" }[] = [];
  for (const [id, dir] of groupRaw) {
    if (dir !== "a" && dir !== "d") return malformed("bad groupBy direction.");
    if (isKnown("groupBy", id) && !groupBy.some((g) => g.columnId === id)) {
      groupBy.push({ columnId: id, direction: dir === "a" ? "asc" : "desc" });
    }
  }

  // Expansion defaults
  const x = raw.get("x");
  let expansionDefaults: ExpansionDefault[] | undefined;
  if (x !== undefined && x !== "") {
    if (!/^[ce]+$/.test(x)) return malformed("bad expansion segment.");
    expansionDefaults = [...x].map((c): ExpansionDefault => (c === "e" ? "expanded" : "collapsed"));
  }

  // Widths
  const widthsRaw = decodeIdSuffix(items("w"));
  if (!widthsRaw) return malformed("bad widths segment.");
  const widths: Record<string, ColumnWidth> = {};
  for (const [id, w] of widthsRaw) {
    if (w !== "auto" && !UNSIGNED_INT.test(w)) return malformed("bad width.");
    if (!isKnown("widths", id)) continue;
    if (w === "auto") widths[id] = "auto";
    else if (Number(w) >= ctx.minWidth && Number(w) > 0) widths[id] = Number(w);
    else dropped.push({ facet: "widths", ref: id, widensResult: false });
  }

  // Density
  const d = raw.get("d");
  let density: { rowHeight: number } | undefined;
  if (d !== undefined && d !== "") {
    if (!UNSIGNED_INT.test(d) || !(Number(d) > 0)) return malformed("bad row height.");
    density = { rowHeight: Number(d) };
  }

  return ok({
    state: {
      version: 1,
      columns: { order, widths, hidden, pinned },
      sort,
      groupBy,
      ...(expansionDefaults ? { expansionDefaults } : {}),
      filters,
      ...(density ? { density } : {}),
    },
    dropped,
  });
};

// ─── Page string ───────────────────────────────────────────────────────────────

/**
 * Compose the page string `v1!<shell…>!<token>[!<token>]` from app-owned shell fields (layout,
 * linked, look…) and one view token per grid. Shell fields are opaque strings: they are
 * percent-encoded like token values (plain ones such as `standard` or `compact.0.horizontal`
 * come out unchanged), so a `!` in one never splits the string. Tokens never contain `!`.
 */
export const composeViewString = (parts: {
  readonly version: "v1";
  readonly shell: readonly string[];
  readonly tokens: readonly string[];
}): string => [parts.version, ...parts.shell.map(tokEnc), ...parts.tokens].join("!");

/**
 * Parse a page string made by {@link composeViewString}: the `v1` version, `expectedShellFields`
 * shell fields (decoded) and at least one token. Never throws; a wrong version, too few fields,
 * an empty token, a malformed escape or a string over 256 KiB is an `err`. The tokens are not
 * decoded here (use {@link decodeViewToken} per grid).
 */
export const parseViewString = (
  s: string,
  expectedShellFields: number,
): AdapterResult<{ readonly shell: readonly string[]; readonly tokens: readonly string[] }> => {
  if (typeof s !== "string")
    return err(gridError("validation", "Invalid view string: not a string."));
  if (s.length > VIEW_STRING_MAX_LENGTH) {
    return err(gridError("validation", "Invalid view string: too large."));
  }
  const parts = s.trim().split("!");
  if (parts[0] !== PAGE_VERSION) {
    return err(gridError("validation", `Invalid view string: expected version "${PAGE_VERSION}".`));
  }
  const fields = Math.max(
    0,
    Math.trunc(Number.isFinite(expectedShellFields) ? expectedShellFields : 0),
  );
  if (parts.length < 1 + fields + 1) {
    return err(gridError("validation", "Invalid view string: too few fields."));
  }
  const shell: string[] = [];
  for (const part of parts.slice(1, 1 + fields)) {
    const decoded = tokDec(part);
    if (decoded === undefined) {
      return err(gridError("validation", "Invalid view string: malformed escape."));
    }
    shell.push(decoded);
  }
  const tokens = parts.slice(1 + fields);
  if (tokens.some((t) => t === "")) {
    return err(gridError("validation", "Invalid view string: empty token."));
  }
  return ok({ shell, tokens });
};
