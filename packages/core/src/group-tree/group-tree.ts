// Pure group tree and index space (master plan §7.2, D-9, D-25, INV-16, INV-18, INV-19, INV-24;
// phase v2-04 stream a1).
//
// Framework-free: no timers, no adapter calls. The fetch policy (stream a2) asks `windowDemand`
// which blocks a window needs, requests them, and feeds the responses back through
// `resolveGroups` / `resolveRows`. This module records the node store, the expansion state and the
// slot index space; it never fetches.

import type { GridError } from "../adapter/errors";
import type { AggregateValue } from "../aggregates/aggregates";
import {
  DEFAULT_BLOCK_CACHE_POLICY,
  createBlockCache,
  createBlockCacheCore,
  type Block,
  type BlockCache,
  type BlockCacheCore,
  type BlockKey,
  type BlockScope,
  type BlockSettleOutcome,
  type CreateBlockCacheOptions,
  type BlockState,
} from "../fetch/block-cache";
import {
  ROOT_PATH_KEY,
  encodePathKey,
  pathKeyDepth,
  type GroupKey,
  type GroupPath,
  type PathKey,
} from "./path-key";

// ─── Contract types (§7.2) ─────────────────────────────────────────────────────

/** Load state of a group node's children (block 0, or `error` when any child block failed). */
export type NodeStatus = "unloaded" | "loading" | "ready" | "stale" | "error";

/** One group node of the tree (master plan §7.2). Read-only snapshot; watch `version`. */
export interface GroupNode<TMeta = unknown> {
  readonly pathKey: PathKey;
  readonly path: GroupPath;
  /** 0 = top level. */
  readonly level: number;
  /** True when the node's children are data rows. */
  readonly isLeafLevel: boolean;
  /** Leaves under the node; `null` = the server did not report it (E-39). */
  readonly rowCount: number | null;
  /** Direct children; `null` = not yet known. */
  readonly childCount: number | null;
  /** Scalars or dimensioned lists (§7.10). Money values are DecimalString. */
  readonly aggregates: Readonly<Record<string, AggregateValue>>;
  /** Adapter metadata, e.g. Server group meta. */
  readonly meta: TMeta | undefined;
  readonly status: NodeStatus;
  readonly error?: GridError;
  /** Bumped by every `group-update` patch and every toggle of this node; drives `subscribeGroup`. */
  readonly version: number;
  /** Data version the counts were read at. */
  readonly dataVersion: number;
}

/** A `group-update` live patch (§7.2). `rowCount: 0` removes the node (INV-16); its expansion exception is kept (INV-19). */
export interface GroupUpdatePatch<TMeta> {
  readonly kind: "group-update";
  readonly pathKey: PathKey;
  readonly rowCount?: number | null;
  readonly aggregates?: Readonly<Record<string, AggregateValue>>;
  readonly meta?: TMeta;
}

/** Per-level expansion default (D-9). */
export type ExpansionDefault = "collapsed" | "expanded";

/**
 * Expansion state (D-9): `isExpanded(p) = exceptions.has(p) ? d !== "expanded" : d === "expanded"`,
 * where `d = defaults[min(level(p), defaults.length - 1)]` (the last default repeats). Exceptions
 * survive refresh, invalidate, eviction and node removal (INV-19).
 */
export interface ExpansionState {
  /** Length ≥ 1; the last entry repeats for deeper levels. */
  readonly defaults: readonly ExpansionDefault[];
  readonly exceptions: ReadonlySet<PathKey>;
}

// ─── Store-level types ─────────────────────────────────────────────────────────

/** One child group delivered by a group block (server order). */
export interface GroupTreeNodeInput<TMeta = unknown> {
  /** The key of this level (its `field` must equal the level's groupBy field). */
  readonly key: GroupKey;
  /** `0` (or a server `meta.sentinel`) keeps the node at its server offset but never renders it (INV-16). */
  readonly rowCount: number | null;
  readonly childCount?: number | null;
  readonly aggregates?: Readonly<Record<string, AggregateValue>>;
  readonly meta?: TMeta;
}

/** What a group-tree block slot holds: a child group or a data row. */
export type GroupTreeEntry<TRow> =
  | { readonly kind: "group"; readonly pathKey: PathKey }
  | { readonly kind: "row"; readonly id: string; readonly row: TRow };

/** Band sizes around the data rows (INV-18): header rows, draft rows, keep-on-top rows, footer rows. */
export interface GroupTreeAriaBands {
  readonly h: number;
  readonly d: number;
  readonly k: number;
  readonly f?: number;
}

/** What sits at a flat display index. `level` is 0-based (`aria-level` = level + 1). */
export type GroupTreeDisplayRow<TRow> =
  | {
      readonly kind: "group";
      readonly displayIndex: number;
      readonly pathKey: PathKey;
      readonly level: number;
      readonly expanded: boolean;
      /** Parent scope and server offset of the node (§7.2: endpoints carry offsets, not display indices). */
      readonly scope: BlockScope;
      readonly offset: number;
    }
  | {
      readonly kind: "row";
      readonly displayIndex: number;
      readonly scope: BlockScope;
      readonly offset: number;
      readonly rowId: string;
      readonly row: TRow;
      readonly level: number;
      /** 0 = the data row itself; `i ≥ 1` = its tree (child) row `i - 1` inside the same slot (D-25). */
      readonly childIndex: number;
    }
  | {
      /** An unloaded slot (skeleton). Keyed `${scope}#${offset}` (E-45). */
      readonly kind: "placeholder";
      readonly displayIndex: number;
      readonly scope: BlockScope;
      readonly offset: number;
      readonly key: string;
      readonly level: number;
      /** True when the slot is a group header (non-leaf scope), false for a data row. */
      readonly isGroup: boolean;
    }
  | {
      /** The loading row of an expanded node whose children are unknown, or expand-all filler (NB-5). */
      readonly kind: "loading";
      readonly displayIndex: number;
      /** The scope whose blocks will replace this row. */
      readonly scope: BlockScope;
      /** Set when the row belongs to an unloaded child group at `(scope, offset)`. */
      readonly offset?: number;
      readonly key: string;
      readonly level: number;
    };

/** A block a window needs: missing (fetch) or stale (revalidate). Never loading or error (E-44). */
export interface GroupTreeBlockDemand {
  readonly scope: BlockScope;
  readonly blockIndex: number;
  readonly state: "missing" | "stale";
}

/** A block that intersects a window, in any state (pinning, abort hysteresis, error scoping). */
export interface GroupTreeWindowBlock {
  readonly scope: BlockScope;
  readonly blockIndex: number;
  readonly state: BlockState;
}

/** Result of {@link GroupTree.applyPatch}. `removed` feeds `selection:narrowed` (INV-16). */
export interface GroupTreePatchResult {
  readonly applied: boolean;
  readonly removed: readonly PathKey[];
}

/** Result of {@link GroupTree.rowMoved} (E-41): the scopes the fetch policy revalidates with `invalidate` `grouped-row-move`. */
export interface GroupTreeRowMove {
  readonly oldPath: PathKey | undefined;
  readonly revalidate: readonly BlockScope[];
}

export interface CreateGroupTreeOptions<TRow, TMeta = unknown> {
  /** Group-by fields, top level first. Empty = flat (the root's children are data rows). */
  readonly groupBy: readonly string[];
  readonly getRowId: (row: TRow) => string;
  /** Server page size; default 50 (D-7). */
  readonly blockSize?: number;
  /** Resident block cap; default `DEFAULT_BLOCK_CACHE_POLICY.maxBlocks`. */
  readonly maxBlocks?: number;
  /** INV-8 retention (focused, open, editing, keep-on-top rows). */
  readonly retained?: (rowId: string) => boolean;
  /** See `CreateBlockCacheOptions.holds`. */
  readonly holds?: (() => boolean | undefined) | undefined;
  /** Canonical query key of the blocks; default `""`. */
  readonly queryKey?: string;
  /** Initial expansion; default `{ defaults: expansionDefaults ?? ["collapsed"], exceptions: ∅ }`. */
  readonly expansion?: ExpansionState;
  /** The view's per-level defaults, used when a groupBy change resets defaults (D-9). */
  readonly expansionDefaults?: readonly ExpansionDefault[];
  /** Server count-0 sentinel test; default `meta.sentinel === true`. A `rowCount` of 0 is always removed. */
  readonly isSentinel?: (input: GroupTreeNodeInput<TMeta>) => boolean;
}

/** The pure group tree (master plan §7.2). */
export interface GroupTree<TRow, TMeta = unknown> {
  /** The underlying block cache (group blocks and leaf-row blocks, scoped by PathKey; root = `"root"`). */
  readonly cache: BlockCache<GroupTreeEntry<TRow>>;
  readonly blockSize: number;
  getGroupBy(): readonly string[];
  /** A node, or `undefined` when unknown or removed (count 0 / sentinel, INV-16). Survives eviction of its parent's blocks. */
  getNode(pathKey: PathKey): GroupNode<TMeta> | undefined;
  getExpansion(): ExpansionState;
  /** Replaces the expansion state; no fetch by itself. */
  setExpansion(next: ExpansionState): void;
  isExpanded(pathKey: PathKey): boolean;
  /** Toggles one node; never edits descendant exceptions. */
  toggle(pathKey: PathKey, expanded?: boolean): void;
  /** O(1) for all levels: defaults = ["expanded"], exceptions cleared. With `level`, only that level. */
  expandAll(level?: number): void;
  collapseAll(level?: number): void;
  /**
   * A groupBy change (D-9, INV-19): drops exceptions at and below the lowest changed level, resets
   * `defaults` from that level to `expansionDefaults` (or `"collapsed"`), and drops every node and
   * block (the canonical query changed). Returns the lowest changed level, or -1 when unchanged.
   */
  setGroupBy(groupBy: readonly string[], expansionDefaults?: readonly ExpansionDefault[]): number;
  /** Makes a new canonical query key current; nodes and child positions are dropped, expansion kept. */
  setQueryKey(queryKey: string): void;
  /** Refresh (D-27): every block becomes stale and keeps its rows; nodes and expansion are kept. */
  markAllStale(): void;
  /** Refresh `reset`: drops every node and block of the current query; expansion is kept (INV-19). */
  clear(): void;
  /** Corrects the counts of a resident node: its own children answered with a newer total. */
  setNodeCounts(
    pathKey: PathKey,
    counts: { readonly rowCount?: number | null; readonly childCount?: number | null },
  ): void;
  /** Root counts: `childCount` = top-level groups (grouped), `rowCount` = all leaves. */
  setRootCounts(counts: {
    readonly rowCount?: number | null;
    readonly childCount?: number | null;
  }): void;
  /** Marks a block loading; false = do not fetch (duplicate). `scope` is a PathKey (`ROOT_PATH_KEY` = root). */
  request(scope: PathKey, blockIndex: number, epoch: number): boolean;
  /** A group block of `parent`'s children. `childCount` (when given) updates the parent's. */
  resolveGroups(
    parent: PathKey,
    blockIndex: number,
    epoch: number,
    children: readonly GroupTreeNodeInput<TMeta>[],
    info?: {
      readonly childCount?: number | null;
      readonly rowCount?: number | null;
      readonly dataVersion?: number;
      /** Blocks of rows that came inline with these groups: they count against `maxBlocks`. */
      readonly inlineBlocks?: number;
    },
  ): BlockSettleOutcome;
  /** A leaf block of `parent`'s data rows. `rowCount` (when given) updates the parent's. */
  resolveRows(
    parent: PathKey,
    blockIndex: number,
    epoch: number,
    rows: readonly TRow[],
    info?: { readonly rowCount?: number | null },
  ): BlockSettleOutcome;
  reject(scope: PathKey, blockIndex: number, epoch: number, error: GridError): BlockSettleOutcome;
  abort(scope: PathKey, blockIndex: number): boolean;
  /** Evicts per the cache's LRU; nodes survive (they exist independently of their parent's blocks). */
  evict(): readonly Block<GroupTreeEntry<TRow>>[];
  /** The block that lists this group. */
  listOf(pathKey: PathKey): Block<GroupTreeEntry<TRow>> | undefined;
  /**
   * Forgets the nodes that no list holds any more (the server dropped the group), with their blocks.
   * Their expansion exceptions stay (INV-19). Returns their keys.
   */
  sweep(): readonly PathKey[];
  /** Applies a `group-update`: repaint (`version++`) without collapsing or refetching children. */
  applyPatch(patch: GroupUpdatePatch<TMeta>): GroupTreePatchResult;
  /** Keep-on-top rows: their natural slot has row count 0 while held (§7.2 slots). */
  setHeldRows(rowIds: ReadonlySet<string>): void;
  /**
   * Tree (child) rows of a data row (D-25): `n` expanded children (slot = 1 + n), `null` while
   * loading (slot = 1 + 1, size not exact), `undefined` / 0 when collapsed.
   */
  setRowChildren(rowId: string, count: number | null | undefined): void;
  /** Total display rows (data rows of the ARIA grid excluding the bands). */
  size(): number;
  /** True when every term of the size is known (no estimate, no loading row, no unresolved held row). */
  isExact(): boolean;
  /** What sits at a display index; O(depth · log n). */
  locate(displayIndex: number): GroupTreeDisplayRow<TRow> | undefined;
  /** Display index of the slot `(scope, offset)`; `undefined` when hidden (collapsed, removed, held). */
  displayIndexOf(scope: PathKey, offset: number): number | undefined;
  /** Display index of a group header; `undefined` when not visible. */
  displayIndexOfGroup(pathKey: PathKey): number | undefined;
  /** Blocks needed to fill display rows `first..last` (inclusive). Never collapsed or count-0 nodes. */
  windowDemand(first: number, last: number): readonly GroupTreeBlockDemand[];
  /** Every block behind display rows `first..last` (inclusive), in display order, in any state. */
  windowBlocks(first: number, last: number): readonly GroupTreeWindowBlock[];
  /** Counts of a node (`ROOT_PATH_KEY` = root) without the snapshot `getNode` builds. */
  countsOf(
    pathKey: PathKey,
  ): { readonly rowCount: number | null; readonly childCount: number | null } | undefined;
  /** Position of the child group at a server offset; groups that are never rendered do not count. */
  positionOf(
    parent: PathKey,
    offset: number,
  ): { readonly posInSet: number; readonly setSize: number | undefined };
  /**
   * `(scope, server offset)` of a resident data row, visible or not. Of several copies (a row that
   * moved while only one place was read again) the one on display counts, else the latest one.
   */
  slotOfRow(rowId: string): { readonly scope: PathKey; readonly offset: number } | undefined;
  /** INV-18: h + d + k + 1 + displayIndex. */
  ariaRowIndex(displayIndex: number, bands: GroupTreeAriaBands): number;
  /** INV-18: h + d + k + Σ slot row counts + f, or -1 while any term is unknown. */
  ariaRowCount(bands: GroupTreeAriaBands): number;
  /** Children of an expanded node by server offset `[from, to)`: PathKey, row id, or `undefined` = placeholder. */
  getChildrenWindow(
    pathKey: PathKey,
    from: number,
    to: number,
  ): readonly (PathKey | string | undefined)[];
  /** The group of a resident leaf row. */
  getParentPath(rowId: string): PathKey | undefined;
  /** E-41: a row-update moved `rowId` between groups; returns the scopes to revalidate. */
  rowMoved(rowId: string): GroupTreeRowMove;
  /** Error blocks of a node, for the caller to re-request with `FetchReason { kind: "retry" }` (never automatic, E-44). */
  retry(pathKey: PathKey): readonly BlockKey[];
  subscribeGroup(pathKey: PathKey, cb: () => void): () => void;
  /** Called after every change to the index space or a node. */
  subscribe(cb: () => void): () => void;
}

// ─── Ordering ──────────────────────────────────────────────────────────────────

const isEmptyKey = (v: unknown): boolean =>
  v === null || v === undefined || v === "" || (typeof v === "number" && Number.isNaN(v));

const typeRank = (v: unknown): number => {
  if (typeof v === "boolean") return 0;
  if (typeof v === "number" || typeof v === "bigint") return 1;
  if (v instanceof Date) return 2;
  if (typeof v === "string") return 3;
  return 4;
};

/**
 * Group key order (§8.5, T-GT-12): by `direction` (ascending by default), empty keys (`null`,
 * `undefined`, `""`, `NaN`) last in both directions.
 * The in-memory adapter sorts groups with it; server adapters keep the server order.
 */
export const compareGroupKeys = (
  a: unknown,
  b: unknown,
  direction: "asc" | "desc" = "asc",
): number => {
  const ea = isEmptyKey(a);
  const eb = isEmptyKey(b);
  if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1;
  if (direction === "desc") return compareGroupKeys(b, a);
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  const na = a instanceof Date ? a.getTime() : a;
  const nb = b instanceof Date ? b.getTime() : b;
  if (ra === 4) {
    const ja = JSON.stringify(na) ?? "";
    const jb = JSON.stringify(nb) ?? "";
    return ja < jb ? -1 : ja > jb ? 1 : 0;
  }
  return (na as number) < (nb as number) ? -1 : (na as number) > (nb as number) ? 1 : 0;
};

// ─── Expansion helpers ─────────────────────────────────────────────────────────

const defaultAt = (defaults: readonly ExpansionDefault[], level: number): ExpansionDefault =>
  defaults[Math.min(Math.max(0, level), defaults.length - 1)] ?? "collapsed";

/** `isExpanded` per D-9 for a node at `level`. */
export const isExpandedIn = (state: ExpansionState, pathKey: PathKey, level: number): boolean => {
  const d = defaultAt(state.defaults, level);
  return state.exceptions.has(pathKey) ? d !== "expanded" : d === "expanded";
};

/** INV-18 `aria-rowindex` of a data row: `h + d + k + 1 + displayIndex`. */
export const groupTreeAriaRowIndex = (displayIndex: number, bands: GroupTreeAriaBands): number =>
  bands.h + bands.d + bands.k + 1 + displayIndex;

// ─── Fenwick tree over slot sizes ──────────────────────────────────────────────

class Fenwick {
  readonly n: number;
  readonly #tree: Float64Array;
  readonly #high: number;

  constructor(values: readonly number[]) {
    this.n = values.length;
    this.#tree = new Float64Array(this.n + 1);
    for (let i = 0; i < this.n; i += 1) this.#tree[i + 1] = values[i] ?? 0;
    for (let i = 1; i <= this.n; i += 1) {
      const j = i + (i & -i);
      if (j <= this.n) this.#tree[j] = (this.#tree[j] ?? 0) + (this.#tree[i] ?? 0);
    }
    let high = 1;
    while (high * 2 <= this.n) high *= 2;
    this.#high = high;
  }

  add(i: number, delta: number): void {
    for (let j = i + 1; j <= this.n; j += j & -j) this.#tree[j] = (this.#tree[j] ?? 0) + delta;
  }

  /** Sum of slots `[0, i)`. */
  prefix(i: number): number {
    let sum = 0;
    for (let j = Math.min(i, this.n); j > 0; j -= j & -j) sum += this.#tree[j] ?? 0;
    return sum;
  }

  /** The slot containing `target` (largest `i` with `prefix(i) <= target`); zero-size slots are skipped. */
  find(target: number): number {
    let pos = 0;
    let rem = target;
    for (let step = this.#high; step > 0; step >>= 1) {
      const next = pos + step;
      if (next <= this.n && (this.#tree[next] ?? 0) <= rem) {
        pos = next;
        rem -= this.#tree[next] ?? 0;
      }
    }
    return pos;
  }
}

// ─── Implementation ────────────────────────────────────────────────────────────

interface NodeRec<TMeta> {
  readonly pathKey: PathKey;
  readonly path: GroupPath;
  readonly level: number; // -1 for the root
  readonly parent: PathKey; // the root's parent is itself
  offset: number | undefined;
  rowCount: number | null;
  childCount: number | null;
  aggregates: Readonly<Record<string, AggregateValue>>;
  meta: TMeta | undefined;
  removed: boolean;
  version: number;
  dataVersion: number;
}

interface Slot {
  readonly size: number;
  readonly exact: boolean;
}

interface GroupLayout {
  readonly kind: "group";
  readonly gen: number;
  readonly n: number;
  readonly sizes: number[];
  readonly inexact: Uint8Array;
  inexactCount: number;
  /** Server offsets of the loaded groups that are never rendered (INV-16). */
  readonly hidden: readonly number[];
  /** The unknown slots make up the sizing floor: they depend on the size of every other slot. */
  readonly spread: boolean;
  readonly fw: Fenwick;
}

interface LeafAdjust {
  readonly offset: number;
  /** Slot row count: 0 while held, else 1 + tree children. */
  readonly size: number;
}

interface LeafLayout {
  readonly kind: "leaf";
  readonly gen: number;
  readonly base: number;
  readonly adjust: readonly LeafAdjust[];
  readonly total: number;
  readonly exact: boolean;
}

type Layout = GroupLayout | LeafLayout;

const ROOT = ROOT_PATH_KEY;
const scopeOf = (pk: PathKey): BlockScope => (pk === ROOT ? "root" : pk);
const asSlot = (size: number, exact: boolean): Slot => ({ size, exact });

/** Members only `createGroupTree` adds; the grid runs on the core alone, so it does not ship them. */
type GroupTreeExtras =
  | "getNode"
  | "setRootCounts"
  | "windowDemand"
  | "ariaRowIndex"
  | "getChildrenWindow"
  | "getParentPath"
  | "rowMoved"
  | "retry"
  | "subscribeGroup"
  | "subscribe";

/** The tree the grid runs on: node store, expansion and index space. */
export interface GroupTreeCore<TRow, TMeta = unknown> extends Omit<
  GroupTree<TRow, TMeta>,
  GroupTreeExtras | "cache"
> {
  readonly cache: BlockCacheCore<GroupTreeEntry<TRow>>;
}

/** What the extras of `createGroupTree` read of the core. */
interface GroupTreeInternals<TRow, TMeta> {
  readonly nodes: ReadonlyMap<PathKey, NodeRec<TMeta>>;
  readonly childIndex: ReadonlyMap<PathKey, ReadonlyMap<number, PathKey>>;
  isLeafLevel(rec: NodeRec<TMeta>): boolean;
  expandedRec(rec: NodeRec<TMeta>): boolean;
  rowAt(scope: PathKey, offset: number): { id: string; row: TRow } | undefined;
}

/** Called after every change to the index space or a node (`changed`) and for the node itself. */
interface GroupTreeHooks<TRow> {
  createCache(
    options: CreateBlockCacheOptions<GroupTreeEntry<TRow>>,
  ): BlockCacheCore<GroupTreeEntry<TRow>>;
  changed(): void;
  groupChanged(pathKey: PathKey): void;
}

/** `createGroupTree` without its extras. No side effects. */
export const createGroupTreeCore = <TRow, TMeta = unknown>(
  options: CreateGroupTreeOptions<TRow, TMeta>,
  hooks?: GroupTreeHooks<TRow>,
): GroupTreeCore<TRow, TMeta> & { readonly internals: GroupTreeInternals<TRow, TMeta> } => {
  const blockSize = options.blockSize ?? DEFAULT_BLOCK_CACHE_POLICY.blockSize;
  const isSentinel =
    options.isSentinel ??
    ((input: GroupTreeNodeInput<TMeta>): boolean =>
      typeof input.meta === "object" &&
      input.meta !== null &&
      (input.meta as { readonly sentinel?: unknown }).sentinel === true);
  const entryId = (e: GroupTreeEntry<TRow>): string =>
    e.kind === "row" ? e.id : `\u0000group:${e.pathKey}`;
  const retained = options.retained;
  const cache = (hooks?.createCache ?? createBlockCacheCore<GroupTreeEntry<TRow>>)({
    policy: { maxBlocks: options.maxBlocks ?? DEFAULT_BLOCK_CACHE_POLICY.maxBlocks },
    retained: (id) => retained !== undefined && !id.startsWith("\u0000") && retained(id),
    getRowId: entryId,
    holds: options.holds,
  });
  let queryKey = options.queryKey ?? "";
  cache.setQueryKey(queryKey);

  let groupBy: readonly string[] = [...options.groupBy];
  let viewDefaults = options.expansionDefaults;
  let expansion: ExpansionState = options.expansion ?? {
    defaults: viewDefaults && viewDefaults.length > 0 ? [...viewDefaults] : ["collapsed"],
    exceptions: new Set<PathKey>(),
  };

  const nodes = new Map<PathKey, NodeRec<TMeta>>();
  const childIndex = new Map<PathKey, Map<number, PathKey>>();
  const layouts = new Map<PathKey, Layout>();
  let gen = 0;
  let held: ReadonlySet<string> = new Set<string>();
  const rowChildren = new Map<string, number | null>();

  const makeRoot = (): NodeRec<TMeta> => ({
    pathKey: ROOT,
    path: [],
    level: -1,
    parent: ROOT,
    offset: undefined,
    rowCount: null,
    childCount: null,
    aggregates: {},
    meta: undefined,
    removed: false,
    version: 0,
    dataVersion: 0,
  });
  nodes.set(ROOT, makeRoot());
  const root = (): NodeRec<TMeta> => nodes.get(ROOT) as NodeRec<TMeta>;

  const notify = (): void => hooks?.changed();
  const notifyGroup = (pk: PathKey): void => hooks?.groupChanged(pk);

  const isLeafLevel = (rec: NodeRec<TMeta>): boolean => rec.level === groupBy.length - 1;
  const expandedRec = (rec: NodeRec<TMeta>): boolean =>
    rec.pathKey === ROOT || isExpandedIn(expansion, rec.pathKey, rec.level);
  const keyOf = (scope: PathKey, blockIndex: number): BlockKey => ({
    queryKey,
    scope: scopeOf(scope),
    blockIndex,
  });

  /** All levels below `level` default to expanded (NB-5 floor). */
  const descendantsDefaultExpanded = (level: number): boolean => {
    for (let l = level + 1; l < groupBy.length; l += 1) {
      if (defaultAt(expansion.defaults, l) !== "expanded") return false;
    }
    return true;
  };

  /** A child slot whose node is unknown (its block is not loaded): sized by its level default. */
  const unknownSlot = (level: number): Slot =>
    asSlot(defaultAt(expansion.defaults, level) === "expanded" ? 2 : 1, false);

  const childAt = (parent: PathKey, offset: number): NodeRec<TMeta> | undefined => {
    const pk = childIndex.get(parent)?.get(offset);
    return pk === undefined ? undefined : nodes.get(pk);
  };

  /** Resident row entry at `(scope, offset)`; another copy of the row may stand for it. */
  const rowAt = (scope: PathKey, offset: number): { id: string; row: TRow } | undefined => {
    const block = cache.get(keyOf(scope, Math.floor(offset / blockSize)));
    const entry = block?.rows[offset % blockSize];
    if (entry?.kind !== "row") return undefined;
    const at = locateRow(entry.id);
    return at?.scope === scope && at.offset === offset ? entry : undefined;
  };

  /** True when the slot belongs to an open group whose ancestors are open too. */
  const onDisplay = ({ scope, offset }: { scope: PathKey; offset: number }): boolean => {
    const rec = nodes.get(scope);
    return (
      rec !== undefined && visible(rec) && expandedRec(rec) && offset < (rec.rowCount ?? Infinity)
    );
  };

  /** `(scope, offset)` of a resident data row of the current query, if any. */
  const locateRow = (rowId: string): { scope: PathKey; offset: number } | undefined => {
    let found: { scope: PathKey; offset: number } | undefined;
    // The cache lists the copies in the order they landed.
    for (const loc of cache.locate(rowId)) {
      if (loc.block.key.queryKey !== queryKey) continue;
      const scope = loc.block.key.scope;
      if (scope.startsWith("children:")) continue;
      const at = {
        scope: scope === "root" ? ROOT : (scope as PathKey),
        offset: loc.block.key.blockIndex * blockSize + loc.index,
      };
      if (found === undefined || onDisplay(at) || !onDisplay(found)) found = at;
    }
    return found;
  };

  const buildLeaf = (rec: NodeRec<TMeta>): LeafLayout => {
    const base = rec.pathKey === ROOT ? (rec.rowCount ?? 0) : (rec.rowCount ?? 1);
    let exact = rec.rowCount !== null;
    const adjust: LeafAdjust[] = [];
    const ids = new Set<string>([...held, ...rowChildren.keys()]);
    for (const id of ids) {
      const at = locateRow(id);
      if (!at || at.scope !== rec.pathKey || at.offset >= base) continue;
      if (held.has(id)) {
        adjust.push({ offset: at.offset, size: 0 });
        continue;
      }
      const n = rowChildren.get(id);
      if (n === null) exact = false;
      adjust.push({ offset: at.offset, size: 1 + (n === null ? 1 : (n ?? 0)) });
    }
    adjust.sort((a, b) => a.offset - b.offset);
    let total = base;
    for (const a of adjust) total += a.size - 1;
    return { kind: "leaf", gen, base, adjust, total, exact };
  };

  const buildGroup = (rec: NodeRec<TMeta>): GroupLayout => {
    const n = Math.max(0, rec.childCount ?? 0);
    // Every slot starts unknown; only resident children are visited (10,000 groups, 50 loaded).
    const sizes = Array.from<number>({ length: n }).fill(1);
    const inexact = new Uint8Array(n).fill(1);
    const hidden: number[] = [];
    let inexactCount = n;
    let unknown = n;
    let loadedRows = 0;
    const known = childIndex.get(rec.pathKey);
    for (const [i, pk] of known ?? []) {
      const child = nodes.get(pk);
      if (child === undefined || i >= n) continue;
      const s = slotOf(child);
      sizes[i] = s.size;
      unknown -= 1;
      loadedRows += s.size;
      if (child.removed) hidden.push(i);
      if (s.exact) {
        inexact[i] = 0;
        inexactCount -= 1;
      }
    }
    // The sizing floor of D-9 (NB-5) is spread over the unknown slots, so a jump lands on the block
    // that belongs there and not on filler rows after the last group.
    const spread = unknown > 0 && rec.pathKey !== ROOT && descendantsDefaultExpanded(rec.level);
    const floor = spread ? (rec.rowCount ?? 0) + n - loadedRows - unknown : 0;
    const below = Math.max(floor, (unknownSlot(rec.level + 1).size - 1) * unknown);
    let seen = 0;
    for (let i = 0; below > 0 && seen < unknown; i += 1) {
      if (known?.has(i)) continue;
      const before = Math.floor((seen * below) / unknown);
      seen += 1;
      sizes[i] = 1 + Math.floor((seen * below) / unknown) - before;
    }
    return {
      kind: "group",
      gen,
      n,
      sizes,
      inexact,
      inexactCount,
      hidden: hidden.sort((a, b) => a - b),
      spread,
      fw: new Fenwick(sizes),
    };
  };

  const layoutOf = (rec: NodeRec<TMeta>): Layout => {
    const cur = layouts.get(rec.pathKey);
    if (cur && cur.gen === gen) return cur;
    const next = isLeafLevel(rec) ? buildLeaf(rec) : buildGroup(rec);
    layouts.set(rec.pathKey, next);
    return next;
  };

  /** Children region of an expanded node (or the root): rows after the header. */
  const region = (rec: NodeRec<TMeta>): Slot => {
    if (rec.pathKey === ROOT && !isLeafLevel(rec) && rec.childCount === null)
      return asSlot(0, false);
    if (!isLeafLevel(rec) && rec.childCount === null) return asSlot(1, false); // one loading row
    const l = layoutOf(rec);
    if (l.kind === "leaf") return asSlot(l.total, l.exact);
    return asSlot(l.fw.prefix(l.n), l.inexactCount === 0);
  };

  /** Slot size of a node inside its parent (§7.2 index space). */
  function slotOf(rec: NodeRec<TMeta>): Slot {
    if (rec.removed) return asSlot(0, true);
    if (!expandedRec(rec)) return asSlot(1, true);
    let r = region(rec);
    if (!isLeafLevel(rec) && rec.childCount === null && descendantsDefaultExpanded(rec.level)) {
      r = asSlot(Math.max(r.size, rec.rowCount ?? 0), false); // NB-5 floor with childCount unknown
    }
    return asSlot(1 + r.size, r.exact);
  }

  /** Re-derives `pk`'s slot in every current ancestor layout (O(depth · log n)). */
  const refreshUp = (pk: PathKey): void => {
    let k = pk;
    while (k !== ROOT) {
      const rec = nodes.get(k);
      if (!rec) return;
      const parentLayout = layouts.get(rec.parent);
      if (
        parentLayout?.kind === "group" &&
        parentLayout.gen === gen &&
        rec.offset !== undefined &&
        rec.offset < parentLayout.n &&
        childIndex.get(rec.parent)?.get(rec.offset) === k
      ) {
        const s = slotOf(rec);
        const i = rec.offset;
        const delta = s.size - (parentLayout.sizes[i] ?? 0);
        if (delta !== 0) {
          parentLayout.fw.add(i, delta);
          parentLayout.sizes[i] = s.size;
          if (parentLayout.spread) layouts.delete(rec.parent);
        }
        const was = parentLayout.inexact[i] === 1;
        if (was !== !s.exact) {
          parentLayout.inexact[i] = s.exact ? 0 : 1;
          parentLayout.inexactCount += s.exact ? -1 : 1;
        }
      }
      k = rec.parent;
    }
  };

  const dirty = (pk: PathKey): void => {
    layouts.delete(pk);
    refreshUp(pk);
  };
  /** Rows landed, left or came on display: another copy of a row may count now (`locateRow`). */
  const rowsMoved = (pk: PathKey): void => {
    if (held.size + rowChildren.size > 0) gen += 1;
    else dirty(pk);
  };

  const visible = (rec: NodeRec<TMeta>): boolean => {
    let cur: NodeRec<TMeta> | undefined = rec;
    if (cur.removed) return false;
    while (cur && cur.pathKey !== ROOT) {
      const parent = nodes.get(cur.parent);
      if (!parent || parent.removed || !expandedRec(parent)) return false;
      cur = parent;
    }
    return true;
  };

  const displayIndexOf = (scope: PathKey, offset: number): number | undefined => {
    const rec = nodes.get(scope);
    if (!rec || offset < 0 || !visible(rec) || !expandedRec(rec)) return undefined;
    let base = 0;
    if (rec.pathKey !== ROOT) {
      const header = displayIndexOfGroup(rec.pathKey);
      if (header === undefined) return undefined;
      base = header + 1;
    }
    if (!isLeafLevel(rec) && rec.childCount === null) return undefined;
    const l = layoutOf(rec);
    if (l.kind === "group") {
      if (offset >= l.n || (l.sizes[offset] ?? 0) === 0) return undefined;
      return base + l.fw.prefix(offset);
    }
    if (offset >= l.base) return undefined;
    let idx = offset;
    for (const a of l.adjust) {
      if (a.offset > offset) break;
      if (a.offset === offset) {
        if (a.size === 0) return undefined;
        break;
      }
      idx += a.size - 1;
    }
    return base + idx;
  };

  function displayIndexOfGroup(pk: PathKey): number | undefined {
    const rec = nodes.get(pk);
    if (!rec || pk === ROOT || rec.offset === undefined) return undefined;
    if (childIndex.get(rec.parent)?.get(rec.offset) !== pk) return undefined;
    return displayIndexOf(rec.parent, rec.offset);
  }

  const placeholderKey = (scope: BlockScope, offset: number): string => `${scope}#${offset}`;

  const locateIn = (
    rec: NodeRec<TMeta>,
    r: number,
    displayIndex: number,
  ): GroupTreeDisplayRow<TRow> | undefined => {
    const scope = scopeOf(rec.pathKey);
    const level = rec.level + 1;
    if (!isLeafLevel(rec) && rec.childCount === null) {
      const key = r === 0 ? `${scope}#loading` : `${scope}#fill:${r}`;
      return { kind: "loading", displayIndex, scope, key, level };
    }
    const l = layoutOf(rec);
    if (l.kind === "leaf") {
      let cur = 0;
      let prev = 0;
      let offset = -1;
      let childIdx = 0;
      for (const a of l.adjust) {
        const plain = a.offset - prev;
        if (r < cur + plain) break;
        cur += plain;
        if (r < cur + a.size) {
          offset = a.offset;
          childIdx = r - cur;
          break;
        }
        cur += a.size;
        prev = a.offset + 1;
      }
      if (offset < 0) offset = prev + (r - cur);
      if (offset >= l.base) return undefined;
      const entry = rowAt(rec.pathKey, offset);
      if (!entry) {
        return {
          kind: "placeholder",
          displayIndex,
          scope,
          offset,
          key: placeholderKey(scope, offset),
          level,
          isGroup: false,
        };
      }
      return {
        kind: "row",
        displayIndex,
        scope,
        offset,
        rowId: entry.id,
        row: entry.row,
        level,
        childIndex: childIdx,
      };
    }
    const i = l.fw.find(r);
    const rem = r - l.fw.prefix(i);
    const child = childAt(rec.pathKey, i);
    if (child) {
      if (rem === 0) {
        return {
          kind: "group",
          displayIndex,
          pathKey: child.pathKey,
          level: child.level,
          expanded: expandedRec(child),
          scope,
          offset: i,
        };
      }
      return locateIn(child, rem - 1, displayIndex);
    }
    if (rem === 0) {
      return {
        kind: "placeholder",
        displayIndex,
        scope,
        offset: i,
        key: placeholderKey(scope, i),
        level,
        isGroup: true,
      };
    }
    return {
      kind: "loading",
      displayIndex,
      scope,
      offset: i,
      key: `${placeholderKey(scope, i)}#loading${rem === 1 ? "" : `:${rem}`}`,
      level: level + 1,
    };
  };

  const locate = (displayIndex: number): GroupTreeDisplayRow<TRow> | undefined => {
    if (!Number.isInteger(displayIndex) || displayIndex < 0) return undefined;
    const rec = root();
    if (displayIndex >= region(rec).size) return undefined;
    return locateIn(rec, displayIndex, displayIndex);
  };

  const blockState = (scope: PathKey, blockIndex: number): BlockState =>
    cache.stateOf(keyOf(scope, blockIndex));

  const windowBlocks = (first: number, last: number): readonly GroupTreeWindowBlock[] => {
    const out: GroupTreeWindowBlock[] = [];
    const seen = new Set<string>();
    const want = (scope: PathKey, blockIndex: number): void => {
      const id = `${scope}\u0000${blockIndex}`;
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ scope: scopeOf(scope), blockIndex, state: blockState(scope, blockIndex) });
    };
    const rootRec = root();
    if (!isLeafLevel(rootRec) ? rootRec.childCount === null : rootRec.rowCount === null) {
      want(ROOT, 0);
    }
    const total = region(rootRec).size;
    const lo = Math.max(0, Math.floor(first));
    const hi = Math.min(total - 1, Math.floor(last));
    for (let d = lo; d <= hi; d += 1) {
      const row = locate(d);
      if (!row) continue;
      const pk = row.scope === "root" ? ROOT : (row.scope as PathKey);
      // A loading row without an offset: the child count comes with the first block.
      want(pk, Math.floor((row.offset ?? 0) / blockSize));
    }
    return out;
  };

  const isExact = (): boolean => {
    if (!region(root()).exact) return false;
    for (const id of held) if (!locateRow(id)) return false;
    return true;
  };

  const resetNodes = (): void => {
    nodes.clear();
    nodes.set(ROOT, makeRoot());
    childIndex.clear();
    layouts.clear();
    gen += 1;
  };

  const levelOfKey = (pk: PathKey): number => pathKeyDepth(pk) - 1;

  const setExpansionInternal = (next: ExpansionState): void => {
    if (next.defaults.length === 0)
      throw new Error("ExpansionState.defaults must have at least one entry.");
    expansion = { defaults: [...next.defaults], exceptions: new Set(next.exceptions) };
    gen += 1;
    notify();
  };

  const setAll = (value: ExpansionDefault, level: number | undefined): void => {
    if (level === undefined) {
      expansion = { defaults: [value], exceptions: new Set<PathKey>() };
      gen += 1;
      notify();
      return;
    }
    const len = Math.max(expansion.defaults.length, level + 2);
    const defaults: ExpansionDefault[] = [];
    for (let i = 0; i < len; i += 1) defaults.push(defaultAt(expansion.defaults, i));
    defaults[level] = value;
    const exceptions = new Set<PathKey>();
    for (const pk of expansion.exceptions) if (levelOfKey(pk) !== level) exceptions.add(pk);
    expansion = { defaults, exceptions };
    gen += 1;
    notify();
  };

  return {
    cache,
    blockSize,
    getGroupBy: () => groupBy,
    getExpansion: () => expansion,
    setExpansion: setExpansionInternal,
    isExpanded(pathKey) {
      if (pathKey === ROOT) return true;
      return isExpandedIn(expansion, pathKey, levelOfKey(pathKey));
    },
    toggle(pathKey, expanded) {
      if (pathKey === ROOT) return;
      const level = levelOfKey(pathKey);
      const target = expanded ?? !isExpandedIn(expansion, pathKey, level);
      const byDefault = defaultAt(expansion.defaults, level) === "expanded";
      const wantException = target !== byDefault;
      if (wantException === expansion.exceptions.has(pathKey)) return;
      const exceptions = new Set(expansion.exceptions);
      if (wantException) exceptions.add(pathKey);
      else exceptions.delete(pathKey);
      expansion = { defaults: expansion.defaults, exceptions };
      const rec = nodes.get(pathKey);
      if (rec) {
        rec.version += 1;
        if (rowChildren.size > 0) rowsMoved(pathKey);
        else refreshUp(pathKey);
        notifyGroup(pathKey);
      }
      notify();
    },
    expandAll: (level) => setAll("expanded", level),
    collapseAll: (level) => setAll("collapsed", level),
    setGroupBy(next, expansionDefaults) {
      if (expansionDefaults !== undefined) viewDefaults = expansionDefaults;
      let lowest = -1;
      const n = Math.max(next.length, groupBy.length);
      for (let i = 0; i < n; i += 1) {
        if (next[i] !== groupBy[i]) {
          lowest = i;
          break;
        }
      }
      if (lowest < 0) return -1;
      const defaults: ExpansionDefault[] = [];
      for (let i = 0; i < lowest; i += 1) defaults.push(defaultAt(expansion.defaults, i));
      if (viewDefaults && viewDefaults.length > 0) {
        for (let i = Math.min(lowest, viewDefaults.length - 1); i < viewDefaults.length; i += 1) {
          defaults.push(viewDefaults[i] ?? "collapsed");
        }
      } else defaults.push("collapsed");
      const exceptions = new Set<PathKey>();
      for (const pk of expansion.exceptions) if (levelOfKey(pk) < lowest) exceptions.add(pk);
      expansion = { defaults, exceptions };
      groupBy = [...next];
      cache.clear();
      resetNodes();
      notify();
      return lowest;
    },
    setQueryKey(next) {
      if (next === queryKey) return;
      queryKey = next;
      cache.setQueryKey(next);
      resetNodes();
      notify();
    },
    markAllStale() {
      cache.markAllStale(queryKey);
      notify();
    },
    clear() {
      cache.clear();
      resetNodes();
      notify();
    },
    setNodeCounts(pathKey, counts) {
      const rec = nodes.get(pathKey);
      if (!rec || rec.removed) return;
      if (counts.rowCount !== undefined) rec.rowCount = counts.rowCount;
      if (counts.childCount !== undefined) rec.childCount = counts.childCount;
      dirty(pathKey);
      notify();
    },
    request(scope, blockIndex, epoch) {
      const ok = cache.request(keyOf(scope, blockIndex), epoch);
      if (ok) notifyGroup(scope);
      return ok;
    },
    resolveGroups(parent, blockIndex, epoch, children, info) {
      const parentRec = nodes.get(parent);
      if (!parentRec || isLeafLevel(parentRec)) return "stale-dropped";
      const level = parentRec.level + 1;
      const field = groupBy[level] ?? "";
      const start = blockIndex * blockSize;
      const entries: GroupTreeEntry<TRow>[] = [];
      const recs: NodeRec<TMeta>[] = [];
      for (const input of children) {
        const path: GroupPath = [...parentRec.path, { field, value: input.key.value }];
        const pk = encodePathKey(path);
        entries.push({ kind: "group", pathKey: pk });
        const prev = nodes.get(pk);
        const removed = input.rowCount === 0 || isSentinel(input);
        recs.push({
          pathKey: pk,
          path,
          level,
          parent,
          offset: undefined,
          rowCount: removed ? 0 : input.rowCount,
          childCount: input.childCount ?? (prev && !prev.removed ? prev.childCount : null),
          aggregates: input.aggregates ?? {},
          meta: input.meta,
          removed,
          version: (prev?.version ?? -1) + 1,
          dataVersion: info?.dataVersion ?? 0,
        });
      }
      const outcome = cache.resolve(
        keyOf(parent, blockIndex),
        epoch,
        entries,
        start,
        1 + (info?.inlineBlocks ?? 0),
      );
      if (outcome !== "applied") return outcome;
      let index = childIndex.get(parent);
      if (!index) {
        index = new Map();
        childIndex.set(parent, index);
      }
      for (let j = 0; j < blockSize; j += 1) {
        const old = index.get(start + j);
        if (old !== undefined) {
          const oldRec = nodes.get(old);
          if (oldRec && oldRec.offset === start + j) oldRec.offset = undefined;
          index.delete(start + j);
        }
      }
      recs.forEach((rec, j) => {
        const prev = nodes.get(rec.pathKey);
        if (prev && prev.offset !== undefined && prev.offset !== start + j) {
          if (index.get(prev.offset) === rec.pathKey) index.delete(prev.offset);
        }
        rec.offset = start + j;
        index.set(start + j, rec.pathKey);
        nodes.set(rec.pathKey, rec);
        if (
          !prev ||
          prev.removed !== rec.removed ||
          prev.rowCount !== rec.rowCount ||
          prev.childCount !== rec.childCount
        ) {
          layouts.delete(rec.pathKey);
        }
      });
      if (info?.childCount !== undefined) parentRec.childCount = info.childCount;
      if (info?.rowCount !== undefined) parentRec.rowCount = info.rowCount;
      dirty(parent);
      notifyGroup(parent);
      for (const rec of recs) notifyGroup(rec.pathKey);
      notify();
      return outcome;
    },
    resolveRows(parent, blockIndex, epoch, rows, info) {
      const parentRec = nodes.get(parent);
      if (!parentRec || !isLeafLevel(parentRec)) return "stale-dropped";
      const entries: GroupTreeEntry<TRow>[] = rows.map((row) => ({
        kind: "row",
        id: options.getRowId(row),
        row,
      }));
      const outcome = cache.resolve(keyOf(parent, blockIndex), epoch, entries);
      if (outcome !== "applied") return outcome;
      if (info?.rowCount !== undefined) parentRec.rowCount = info.rowCount;
      rowsMoved(parent);
      notifyGroup(parent);
      notify();
      return outcome;
    },
    reject(scope, blockIndex, epoch, error) {
      const outcome = cache.reject(keyOf(scope, blockIndex), epoch, error);
      notifyGroup(scope);
      notify();
      return outcome;
    },
    abort(scope, blockIndex) {
      const ok = cache.abort(keyOf(scope, blockIndex));
      if (ok) notifyGroup(scope);
      return ok;
    },
    evict() {
      const evicted = cache.evict();
      if (evicted.length === 0) return evicted;
      const scopes = new Set<PathKey>();
      for (const b of evicted) {
        const s = b.key.scope;
        if (b.rows.some((e) => e.kind === "row")) scopes.add(s === "root" ? ROOT : (s as PathKey));
      }
      if (held.size > 0 || rowChildren.size > 0) for (const s of scopes) rowsMoved(s);
      notify();
      return evicted;
    },
    listOf: (pathKey) => cache.locate(entryId({ kind: "group", pathKey })).at(-1)?.block,
    sweep() {
      const gone = new Set<PathKey>();
      // A parent is always stored before its children.
      for (const { pathKey, offset, parent } of nodes.values()) {
        if (pathKey !== ROOT && (offset === undefined || gone.has(parent))) gone.add(pathKey);
      }
      if (gone.size === 0) return [];
      for (const { key } of cache.blocks(queryKey)) {
        if (gone.has(key.scope as PathKey)) cache.remove(key);
      }
      for (const pathKey of gone) {
        nodes.delete(pathKey);
        childIndex.delete(pathKey);
        layouts.delete(pathKey);
      }
      return [...gone];
    },
    applyPatch(patch) {
      const rec = nodes.get(patch.pathKey);
      if (!rec || rec.removed || patch.pathKey === ROOT) return { applied: false, removed: [] };
      const removed: PathKey[] = [];
      if (patch.rowCount !== undefined) {
        if (patch.rowCount === 0) {
          rec.removed = true;
          rec.rowCount = 0;
          removed.push(rec.pathKey);
        } else {
          const before = rec.rowCount ?? 0;
          rec.rowCount = patch.rowCount;
          // The group grew: its last block was only partly filled and has slots to load now.
          if (isLeafLevel(rec) && (patch.rowCount ?? 0) > before && before % blockSize > 0) {
            const b = Math.floor(before / blockSize);
            cache.markRangeStale(queryKey, scopeOf(rec.pathKey), b, b);
          }
        }
      }
      if (patch.aggregates !== undefined) rec.aggregates = patch.aggregates;
      if (patch.meta !== undefined) rec.meta = patch.meta;
      rec.version += 1;
      if (patch.rowCount !== undefined) dirty(rec.pathKey);
      if (rec.removed) dirty(rec.parent);
      notifyGroup(rec.pathKey);
      notify();
      return { applied: true, removed };
    },
    setHeldRows(rowIds) {
      held = new Set(rowIds);
      gen += 1;
      notify();
    },
    setRowChildren(rowId, count) {
      const before = rowChildren.has(rowId);
      if (count === undefined || count === 0) {
        if (!before) return;
        rowChildren.delete(rowId);
      } else rowChildren.set(rowId, count);
      const at = locateRow(rowId);
      if (at) dirty(at.scope);
      notify();
    },
    size: () => region(root()).size,
    locate,
    displayIndexOf,
    displayIndexOfGroup,
    windowBlocks,
    countsOf(pathKey) {
      const rec = nodes.get(pathKey);
      return rec && { rowCount: rec.rowCount, childCount: rec.childCount };
    },
    positionOf(parent, offset) {
      const rec = nodes.get(parent);
      const l = rec && layoutOf(rec);
      const hidden = l?.kind === "group" ? l.hidden : [];
      const size = rec?.childCount ?? undefined;
      return {
        posInSet: offset + 1 - hidden.filter((i) => i < offset).length,
        setSize: size === undefined ? undefined : size - hidden.length,
      };
    },
    slotOfRow: locateRow,
    isExact,
    ariaRowCount(bands) {
      if (!isExact()) return -1;
      return bands.h + bands.d + bands.k + region(root()).size + (bands.f ?? 0);
    },
    internals: { nodes, childIndex, isLeafLevel, expandedRec, rowAt },
  };
};

/** Creates the pure group tree (master plan §7.2). No side effects. */
export const createGroupTree = <TRow, TMeta = unknown>(
  options: CreateGroupTreeOptions<TRow, TMeta>,
): GroupTree<TRow, TMeta> => {
  const groupListeners = new Map<PathKey, Set<() => void>>();
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const cb of listeners) cb();
  };
  const notifyGroup = (pk: PathKey): void => {
    const set = groupListeners.get(pk);
    if (set) for (const cb of set) cb();
  };
  let cache!: BlockCache<GroupTreeEntry<TRow>>;
  const { internals, ...core } = createGroupTreeCore<TRow, TMeta>(options, {
    createCache: (o) => (cache = createBlockCache(o)),
    changed: notify,
    groupChanged: notifyGroup,
  });
  const { nodes, childIndex, isLeafLevel, expandedRec, rowAt } = internals;
  const { slotOfRow: locateRow } = core;
  const blocksOf = (scope: PathKey): readonly Block<GroupTreeEntry<TRow>>[] =>
    cache.blocks(cache.currentKey()!, scopeOf(scope));

  const snapshot = (rec: NodeRec<TMeta>): GroupNode<TMeta> => {
    const scope = rec.pathKey;
    const s0 = cache.stateOf({
      queryKey: cache.currentKey()!,
      scope: scopeOf(scope),
      blockIndex: 0,
    });
    let status: NodeStatus = s0 === "missing" ? "unloaded" : s0;
    let error: GridError | undefined;
    for (const b of blocksOf(scope)) {
      if (b.state === "error") {
        status = "error";
        error = b.error;
        break;
      }
    }
    return {
      pathKey: rec.pathKey,
      path: rec.path,
      level: rec.level,
      isLeafLevel: isLeafLevel(rec),
      rowCount: rec.rowCount,
      childCount: rec.childCount,
      aggregates: rec.aggregates,
      meta: rec.meta,
      status,
      ...(error ? { error } : {}),
      version: rec.version,
      dataVersion: rec.dataVersion,
    };
  };

  return {
    ...core,
    cache,
    getNode(pathKey) {
      const rec = nodes.get(pathKey);
      if (!rec || rec.removed || pathKey === ROOT) return undefined;
      return snapshot(rec);
    },
    setRootCounts: (counts) => core.setNodeCounts(ROOT, counts),
    windowDemand(first, last) {
      const out: GroupTreeBlockDemand[] = [];
      for (const { scope, blockIndex, state } of core.windowBlocks(first, last)) {
        if (state === "missing" || state === "stale") out.push({ scope, blockIndex, state });
      }
      return out;
    },
    ariaRowIndex: groupTreeAriaRowIndex,
    getChildrenWindow(pathKey, from, to) {
      const rec = nodes.get(pathKey);
      if (!rec || rec.removed || !expandedRec(rec)) return [];
      const out: (PathKey | string | undefined)[] = [];
      const leaf = isLeafLevel(rec);
      const count = leaf ? rec.rowCount : rec.childCount;
      const end = count === null ? to : Math.min(to, count);
      for (let i = Math.max(0, from); i < end; i += 1) {
        out.push(leaf ? rowAt(pathKey, i)?.id : childIndex.get(pathKey)?.get(i));
      }
      return out;
    },
    getParentPath(rowId) {
      return locateRow(rowId)?.scope;
    },
    rowMoved(rowId) {
      const oldPath = locateRow(rowId)?.scope;
      const revalidate: BlockScope[] = [];
      if (oldPath !== undefined && oldPath !== ROOT) revalidate.push(scopeOf(oldPath));
      revalidate.push("root");
      return { oldPath, revalidate };
    },
    retry(pathKey) {
      return blocksOf(pathKey)
        .filter((b) => b.state === "error")
        .map((b) => b.key);
    },
    subscribeGroup(pathKey, cb) {
      let set = groupListeners.get(pathKey);
      if (!set) {
        set = new Set();
        groupListeners.set(pathKey, set);
      }
      set.add(cb);
      return () => {
        set.delete(cb);
        if (set.size === 0) groupListeners.delete(pathKey);
      };
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
};
