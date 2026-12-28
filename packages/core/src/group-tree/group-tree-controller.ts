/**
 * Group tree controller (phase P4 stream a2): binds the pure `group-tree.ts` to one grid.
 *
 * Owns the tree instance, the expansion state behind the public group ids, and the render rows of
 * the grouped index space. It never fetches: `fetch/group-fetch.ts` reads `tree()` and feeds
 * responses back through `landGroups` / `landRows`.
 *
 * Public ids. The grid's group ids (`GroupRow.id`, `RenderRow.rowId`, `GridState.expandedGroups`)
 * are the adapter's and stay opaque; the tree is keyed by `PathKey`. An id saved for a group that
 * is not loaded waits in `waiting` and becomes a tree exception when the group arrives.
 */
import { err, gridError, invalid, ok, type AdapterResult } from "../adapter/errors";
import type { GroupClause } from "../adapter/query";
import type { BlockSettleOutcome } from "../fetch/block-cache";
import { pathMisfit } from "../grid/group-scope";
import { sameItems, uniqueStrings } from "../grid/internal/equality";
import type {
  GridContext,
  GroupedRows,
  GroupExpansion,
  GroupTree,
  QueryController,
} from "../grid/internal/seams";
import {
  getDetailRowId,
  type DataRenderRow,
  type GroupRenderRow,
  type RenderRow,
} from "../grid/render-row";
import {
  groupKeyId,
  type GroupChildren,
  type GroupRow,
  type GroupScopePart,
} from "../grouping/group-rows";
import { deepValueEquals } from "../grid/state-codec";
import type { ChildRows } from "../rows/child-rows-model";
import {
  createGroupTree,
  type ExpansionDefault,
  type ExpansionState,
  type GroupTree as PureGroupTree,
  type GroupUpdatePatch,
} from "./group-tree";
import {
  ROOT_PATH_KEY,
  encodePathKey,
  parentPathKey,
  pathKeyDepth,
  type PathKey,
} from "./path-key";

export interface GroupTreeControllerDeps<TRow> {
  readonly ctx: Pick<
    GridContext<TRow>,
    "adapter" | "capabilities" | "schema" | "events" | "diagnostics" | "getRowId" | "deferred"
  >;
  readonly query: Pick<QueryController<TRow>, "rowKey" | "committed" | "isGrouped">;
  /** Block geometry of the current adapter. */
  blockSize(): number;
  readonly maxBlocks: number;
  readonly retained: (rowId: string) => boolean;
  readonly initialExpansion?: Partial<GroupExpansion> | undefined;
  /** Rows of a group landed. */
  rowsLanded?(rows: readonly TRow[], scope: PathKey): void;
  /** Groups landed; `groups` are those whose counts are as new as the answer. */
  groupsLanded?(scope: PathKey, groups: readonly PathKey[]): void;
  readonly children?: (() => ChildRows<TRow> | undefined) | undefined;
  isDestroyed(): boolean;
  /**
   * The expansion changed: publish the rows and load what became visible. `single` = one group was
   * toggled, so the publication may wait up to a frame for its first block.
   */
  expansionChanged(kind: "single" | "bulk"): void;
}

/** Rows and groups a group row brings with it. */
const inlineSize = <TRow>(children: GroupChildren<TRow> | undefined): number =>
  children === undefined
    ? 0
    : children.kind === "rows"
      ? children.rows.length
      : children.groups.reduce((n, group) => n + 1 + inlineSize(group.children), 0);

type LateGroups = ReadonlyMap<string, GroupUpdatePatch<unknown>>;

export interface GroupTreeController<TRow> extends GroupTree<TRow>, GroupedRows<TRow> {
  tree(): PureGroupTree<TRow>;
  /** The number of rows under a data row changed: resizes its slot. */
  syncChildren(rowId: string): void;
  /** These blocks were evicted: the children that came inline with their groups go with them. */
  releaseInline(evicted: ReturnType<PureGroupTree<TRow>["evict"]>): void;
  /** Forgets the groups that are on no list any more. */
  sweep(): void;
  /**
   * Children the adapter delivered inline with the group; they need no request. `outdated` once a
   * refresh asked for the group again: its new answer brings the new children.
   */
  inlineChildren(pathKey: PathKey): GroupChildren<TRow> | "outdated" | undefined;
  /** The adapter can be asked for the children of this group. */
  canAsk(pathKey: PathKey): boolean;
  /** What came inline until now is out of date: a refresh, or a live value that it may not have. */
  outdateInline(): void;
  /** The group row at a path key (`undefined` for the root or an unknown group). */
  group(pathKey: PathKey): GroupRow<TRow> | undefined;
  /**
   * Groups that child queries return, as they would be on display with what is open now, also when
   * that changes later. Nothing is kept.
   */
  child(): (
    parent: GroupRow<TRow> | undefined,
    group: GroupRow<TRow>,
  ) => { readonly group: GroupRow<TRow>; readonly pathKey: PathKey; readonly open: boolean };
  /** The list that holds this group is loaded and up to date, and so are its counts. */
  isListed(pathKey: PathKey): boolean;
  /** True when the scope or one of its ancestors is collapsed. */
  isHidden(pathKey: PathKey): boolean;
  /** Applies a `group-update` patch; false when the group is not loaded. */
  update(patch: GroupUpdatePatch<unknown>): boolean;
  landGroups(
    scope: PathKey,
    blockIndex: number,
    epoch: number,
    groups: readonly GroupRow<TRow>[],
    childCount: number,
    /** Each `group-update` that came after it was read. */
    late?: LateGroups,
  ): BlockSettleOutcome;
  landRows(
    scope: PathKey,
    blockIndex: number,
    epoch: number,
    rows: readonly TRow[],
    rowCount: number,
    late?: LateGroups,
  ): BlockSettleOutcome;
}

const COLLAPSED: readonly ExpansionDefault[] = ["collapsed"];
/** Data render rows kept for identity reuse; far above any window. */
const RENDER_ROW_MEMO_LIMIT = 4096;

/** 0-based level of a public group id: `|` separates levels, except inside a JSON string. */
const groupIdLevel = (id: string): number => {
  let level = 0;
  let quoted = false;
  for (let i = 0; i < id.length; i += 1) {
    const ch = id.charAt(i);
    if (quoted && ch === "\\") i += 1;
    else if (ch === '"') quoted = !quoted;
    else if (ch === "|" && !quoted) level += 1;
  }
  return level;
};

const sameExpansion = (a: GroupExpansion, b: GroupExpansion): boolean =>
  a === b ||
  (sameItems(a.expandedGroups, b.expandedGroups) &&
    sameItems(a.collapsedGroups ?? [], b.collapsedGroups ?? []) &&
    sameItems(a.expansionDefaults ?? COLLAPSED, b.expansionDefaults ?? COLLAPSED));

export const createGroupTreeController = <TRow>(
  deps: GroupTreeControllerDeps<TRow>,
): GroupTreeController<TRow> => {
  const { ctx, query } = deps;
  const fieldsOf = (clauses: readonly GroupClause<TRow>[] | undefined): readonly string[] =>
    (clauses ?? []).map((clause) => String(clause.field));

  const groups = new Map<PathKey, GroupRow<TRow>>();
  const pathById = new Map<string, PathKey>();
  /** Counts the children themselves reported, with the epoch of that response. */
  const childReported = new Map<PathKey, { readonly count: number; readonly epoch: number }>();
  /** Groups whose inline children are as new as the last refresh. */
  const freshInline = new Set<PathKey>();
  /** Groups without children, that the adapter cannot be asked for (`GroupRenderRow.canExpand`). */
  const locked = new Set<PathKey>();
  const misfitOf = (group: GroupRow<TRow>): string | undefined =>
    ctx.adapter().getGroupChildren ? undefined : pathMisfit(group.path, ctx);
  /** Ids (expanded or collapsed) whose group has not been loaded yet, with their level. */
  const waiting = new Map<string, number>();
  /** An id is opaque: its text tells the level only while its group was never loaded. */
  const levelOf = (id: string): number => {
    const pathKey = pathById.get(id);
    return pathKey === undefined
      ? (waiting.get(id) ?? groupIdLevel(id))
      : pathKeyDepth(pathKey) - 1;
  };
  let expansion: GroupExpansion = { expandedGroups: [] };

  const createTree = (state?: ExpansionState): PureGroupTree<TRow> =>
    createGroupTree<TRow>({
      groupBy: fieldsOf(query.committed().groupBy),
      getRowId: ctx.getRowId,
      blockSize: deps.blockSize(),
      maxBlocks: deps.maxBlocks,
      retained: deps.retained,
      queryKey: query.rowKey(),
      locked,
      ...(state !== undefined ? { expansion: state } : {}),
    });
  let tree = createTree();

  // ─── Expansion ───────────────────────────────────────────────────────────────
  const defaultAt = (level: number, { defaults } = tree.getExpansion()): ExpansionDefault => {
    return defaults[Math.min(level, defaults.length - 1)] ?? "collapsed";
  };
  const hasExpandedDefault = (defaults: readonly ExpansionDefault[]): boolean =>
    defaults.includes("expanded");

  /** Publishes the id lists next to the tree's defaults (absent while everything is collapsed). */
  const publish = (expanded: readonly string[], collapsed: readonly string[]): void => {
    const { defaults } = tree.getExpansion();
    const next: GroupExpansion = hasExpandedDefault(defaults)
      ? { expandedGroups: expanded, expansionDefaults: defaults, collapsedGroups: collapsed }
      : { expandedGroups: expanded };
    if (!sameExpansion(expansion, next)) expansion = next;
  };

  const currentId = (id: string): string => ctx.adapter().readGroupId?.(id) ?? id;
  /** Ids came from outside, before there were rows that could tell what they are now. */
  let isUnread = false;
  /** Replaces the whole expansion; ids of groups that are not loaded wait for them. */
  const replace = (next: Partial<GroupExpansion>): void => {
    const expanded = uniqueStrings((next.expandedGroups ?? []).map(currentId));
    const collapsed = uniqueStrings((next.collapsedGroups ?? []).map(currentId));
    const defaults =
      next.expansionDefaults !== undefined && next.expansionDefaults.length > 0
        ? next.expansionDefaults
        : COLLAPSED;
    const exceptions = new Set<PathKey>();
    const levels = new Map(waiting);
    waiting.clear();
    const add = (id: string, exceptionUnder: ExpansionDefault): void => {
      const pathKey = pathById.get(id);
      if (pathKey === undefined) {
        waiting.set(id, levels.get(id) ?? groupIdLevel(id));
        return;
      }
      const level = pathKeyDepth(pathKey) - 1;
      if (defaults[Math.min(level, defaults.length - 1)] === exceptionUnder) {
        exceptions.add(pathKey);
      }
    };
    for (const id of expanded) add(id, "collapsed");
    for (const id of collapsed) add(id, "expanded");
    tree.setExpansion({ defaults, exceptions });
    publish(expanded, collapsed);
    isUnread = waiting.size > 0;
  };

  /** A group landed: apply the expansion saved under its id. */
  const settleWaiting = (id: string, pathKey: PathKey): void => {
    if (!waiting.delete(id)) return;
    const collapsedByDefault = defaultAt(pathKeyDepth(pathKey) - 1) === "collapsed";
    if (collapsedByDefault && expansion.expandedGroups.includes(id)) tree.toggle(pathKey, true);
    if (!collapsedByDefault && expansion.collapsedGroups?.includes(id)) tree.toggle(pathKey, false);
  };

  const emitIfChanged = (previous: GroupExpansion, source: "api" | "state"): boolean => {
    if (sameExpansion(previous, expansion)) return false;
    ctx.events.groupExpansionChange.emit({
      ...expansion,
      previousExpandedGroups: previous.expandedGroups,
      source,
    });
    return true;
  };

  // ─── Query binding ───────────────────────────────────────────────────────────
  const forgetData = (): void => {
    groups.clear();
    locked.clear();
    pathById.clear();
    childReported.clear();
    freshInline.clear();
    groupRows.clear();
    dataRows.clear();
  };

  /** Ids of loaded groups go back to `waiting` before the nodes are dropped. */
  const requeue = (): void => {
    const ids = [...expansion.expandedGroups, ...(expansion.collapsedGroups ?? [])];
    const levels = ids.map(levelOf);
    waiting.clear();
    ids.forEach((id, i) => waiting.set(id, levels[i]!));
  };

  /** Follows the committed query: a new key drops every node and block of the old one. */
  let boundKey = query.rowKey();
  let beforeGroupBy: GroupExpansion | undefined;
  const bindQuery = (): void => {
    if (boundKey === query.rowKey()) return;
    boundKey = query.rowKey();
    const lowest = tree.setGroupBy(fieldsOf(query.committed().groupBy));
    beforeGroupBy = undefined;
    if (lowest >= 0) {
      beforeGroupBy = expansion;
      const keep = (ids: readonly string[]) => ids.filter((id) => levelOf(id) < lowest);
      const expanded = keep(expansion.expandedGroups);
      const collapsed = keep(expansion.collapsedGroups ?? []);
      publish(expanded, collapsed);
    }
    tree.setQueryKey(query.rowKey());
    tree.clear();
    requeue();
    forgetData();
  };

  // ─── Landing ─────────────────────────────────────────────────────────────────
  /** Rebases a child-query answer (levels and ids relative to it) onto the parent group. */
  const adopt = (parent: GroupRow<TRow> | undefined, item: GroupRow<TRow>): GroupRow<TRow> => {
    const level = parent === undefined ? 0 : parent.level + 1;
    let group = item;
    // Inline children of another kind than the next level has are left out, and asked for.
    const { children: inline } = item;
    const next = tree.getGroupBy()[level + 1];
    if (inline?.kind === "groups" ? inline.groups.some((g) => g.field !== next) : inline && next) {
      const { children: _other, ...rest } = item;
      group = rest;
    }
    if (group.level === level && group.path.length === level + 1) return group;
    const field = group.field as GroupScopePart<TRow>["field"];
    const own = group.path.at(-1);
    // Its path says which group it is; its key is what the user sees.
    const key = own?.field === field ? own.key : group.key;
    const path: GroupScopePart<TRow>[] = [...(parent?.path ?? []), { field, key }];
    const part = `${String(field)}:${groupKeyId(key)}`;
    return {
      ...group,
      level,
      path,
      id: parent === undefined ? `group:${part}` : `${parent.id}|${part}`,
    };
  };
  const pathKeyOf = (group: GroupRow<TRow>): PathKey =>
    encodePathKey(group.path.map((part) => ({ field: String(part.field), value: part.key })));

  const settleLate = (late: LateGroups | undefined, pathKey: PathKey): void => {
    const patch = late?.get(pathKey);
    if (patch) controller.update(patch);
  };
  const landGroups: GroupTreeController<TRow>["landGroups"] = (
    scope,
    blockIndex,
    epoch,
    items,
    childCount,
    late,
  ) => {
    const parent = groups.get(scope);
    const adopted = items.map((item) => adopt(parent, item));
    const keys = adopted.map(pathKeyOf);
    if (isUnread && items.length > 0) replace(expansion);
    isUnread &&= items.length === 0;
    if (waiting.size > 0) adopted.forEach((group, i) => settleWaiting(group.id, keys[i]!));
    adopted.forEach((group, i) => {
      if (!group.children && misfitOf(group)) locked.add(keys[i]!);
      else locked.delete(keys[i]!);
    });
    const outcome = tree.resolveGroups(
      scope,
      blockIndex,
      epoch,
      adopted.map((group) => ({
        key: { field: String(group.field), value: group.path.at(-1)!.key },
        rowCount: (group.rowCount as number | null | undefined) ?? null,
        meta: (group as { readonly meta?: unknown }).meta, // adapters may add it (INV-16)
        ...(group.children?.kind === "groups"
          ? { childCount: group.children.groups.length }
          : group.childCount !== undefined
            ? { childCount: group.childCount }
            : {}),
      })),
      {
        childCount,
        inlineBlocks: Math.ceil(
          adopted.reduce((n, group) => n + inlineSize(group.children), 0) / tree.blockSize,
        ),
      },
    );
    if (outcome !== "applied") return outcome;
    adopted.forEach((group, i) => {
      const pathKey = keys[i]!;
      const previous = groups.get(pathKey);
      // An unchanged group keeps its identity, so a refresh repaints only the groups that changed.
      if (group.children !== undefined || !deepValueEquals(previous, group)) {
        groups.set(pathKey, group);
      }
      if (previous !== undefined && previous.id !== group.id) pathById.delete(previous.id);
      pathById.set(group.id, pathKey);
      // New inline children replace the blocks seeded from the old ones, and their count.
      if (group.children !== undefined) {
        freshInline.add(pathKey);
        childReported.delete(pathKey);
        if (previous !== undefined) tree.cache.markScopeStale(query.rowKey(), pathKey);
      }
      // The children's own total wins when it is as new as this answer, and stands in for a count
      // the adapter does not send. An old 0 becomes unknown, so that the group can grow again.
      const reported = childReported.get(pathKey);
      if (reported === undefined) return;
      const own = isLeafScope(pathKey) ? group.rowCount : group.childCount;
      if (reported.epoch === epoch) setCount(pathKey, reported.count);
      else if (typeof own !== "number") setCount(pathKey, reported.count || null);
    });
    if (scope !== ROOT_PATH_KEY) childReported.set(scope, { count: childCount, epoch });
    // A count that stands in for one the adapter does not send may be from before the last change.
    const counted = keys.filter(
      (key, i) =>
        typeof adopted[i]!.rowCount === "number" || childReported.get(key)?.epoch === epoch,
    );
    // What the server said of a group since is newer, and no count of the selection is exact by this one.
    if (late?.size) keys.forEach((key) => settleLate(late, key));
    else deps.groupsLanded?.(scope, counted);
    return outcome;
  };

  const isLeafScope = (pathKey: PathKey): boolean =>
    pathKeyDepth(pathKey) === tree.getGroupBy().length;
  const setCount = (pathKey: PathKey, count: number | null): void =>
    tree.setNodeCounts(pathKey, isLeafScope(pathKey) ? { rowCount: count } : { childCount: count });

  const rowOf = (rowId: string): TRow | undefined => {
    // A query that is committed and not bound yet has no rows here.
    const entry = boundKey === query.rowKey() ? tree.slotOfRow(rowId)?.entry : undefined;
    return entry?.kind === "row" ? entry.row : undefined;
  };

  const landRows: GroupTreeController<TRow>["landRows"] = (
    scope,
    blockIndex,
    epoch,
    rows,
    rowCount,
    late,
  ) => {
    const outcome = tree.resolveRows(scope, blockIndex, epoch, rows, { rowCount });
    if (outcome !== "applied") return outcome;
    childReported.set(scope, { count: rowCount, epoch });
    settleLate(late, scope);
    deps.rowsLanded?.(rows, scope);
    return outcome;
  };

  // ─── Render rows ─────────────────────────────────────────────────────────────
  const groupRows = new Map<PathKey, GroupRenderRow<TRow>>();
  const dataRows = new Map<string, Exclude<RenderRow<TRow>, GroupRenderRow<TRow>>>();
  let details: readonly string[] = [];

  const children = (): ChildRows<TRow> | undefined => deps.children?.();
  /** The rows in the slot of a data row, after the row itself: its detail row, then its lines. */
  const linesOf = (rowId: string) => children()?.below(rowId, tree.getGroupBy().length) ?? [];
  const extraRows = (rowId: string): number =>
    (detailSet.has(rowId) ? 1 : 0) + linesOf(rowId).length;

  const groupRenderRow = (
    pathKey: PathKey,
    expanded: boolean,
    scope: PathKey,
    offset: number,
  ): GroupRenderRow<TRow> => {
    const group = groups.get(pathKey)!;
    const { posInSet, setSize } = tree.positionOf(scope, offset);
    const cached = groupRows.get(pathKey);
    if (
      cached?.group === group &&
      cached.expanded === expanded &&
      cached.posInSet === posInSet &&
      cached.setSize === setSize
    ) {
      return cached;
    }
    const row: GroupRenderRow<TRow> = {
      kind: "group",
      rowId: group.id,
      group,
      expanded,
      ...(locked.has(pathKey) && { canExpand: false }),
      posInSet,
      ...(setSize !== undefined ? { setSize } : {}),
    };
    groupRows.set(pathKey, row);
    return row;
  };
  const remember = (
    row: Exclude<RenderRow<TRow>, GroupRenderRow<TRow>>,
  ): Exclude<RenderRow<TRow>, GroupRenderRow<TRow>> => {
    if (dataRows.size >= RENDER_ROW_MEMO_LIMIT) dataRows.clear();
    dataRows.set(row.rowId, row);
    return row;
  };
  const dataRenderRow = (
    rowId: string,
    row: TRow,
    scope: PathKey,
    offset: number,
    level: number,
  ): RenderRow<TRow> => {
    const posInSet = offset + 1;
    const setSize = tree.countsOf(scope)?.rowCount ?? undefined;
    const cached = dataRows.get(rowId);
    const plain: DataRenderRow<TRow> =
      cached?.kind === "data" &&
      cached.row === row &&
      cached.level === level &&
      cached.posInSet === posInSet &&
      cached.setSize === setSize
        ? cached
        : {
            kind: "data",
            rowId,
            row,
            level,
            posInSet,
            ...(setSize !== undefined ? { setSize } : {}),
          };
    const own = children()?.mark(plain) ?? plain;
    return own === cached ? own : remember(own);
  };

  const rowAt = (displayIndex: number): RenderRow<TRow> | undefined => {
    const at = tree.locate(displayIndex);
    if (at === undefined) return undefined;
    const scope = at.scope === "root" ? ROOT_PATH_KEY : (at.scope as PathKey);
    if (at.kind === "group") return groupRenderRow(at.pathKey, at.expanded, scope, at.offset);
    if (at.kind === "row") {
      if (at.childIndex === 0) {
        return dataRenderRow(at.rowId, at.row, scope, at.offset, at.level);
      }
      const line = at.childIndex - (detailSet.has(at.rowId) ? 2 : 1);
      if (line >= 0) return linesOf(at.rowId)[line];
      const rowId = getDetailRowId(at.rowId);
      const cached = dataRows.get(rowId);
      if (cached?.kind === "detail" && cached.row === at.row) return cached;
      return remember({
        kind: "detail",
        rowId,
        parentRowId: at.rowId,
        row: at.row,
        level: at.level + 1,
      });
    }
    // Without an offset it stands for the first block, which brings the number of children.
    const failed =
      tree.cache.stateOf({
        queryKey: query.rowKey(),
        scope: at.scope,
        blockIndex: Math.floor((at.offset ?? 0) / tree.blockSize),
      }) === "error";
    const state = failed ? "error" : "loading";
    const cached = dataRows.get(at.key);
    if (cached?.kind === "placeholder" && cached.state === state) return cached;
    return remember({ kind: "placeholder", rowId: at.key, level: at.level, state });
  };

  const indexOf = (rowId: string): number | undefined => {
    const pathKey = pathById.get(rowId);
    if (pathKey !== undefined) return tree.displayIndexOfGroup(pathKey);
    const slot = tree.slotOfRow(rowId);
    if (slot !== undefined) return tree.displayIndexOf(slot.scope, slot.offset);
    if (rowId.startsWith("detail:")) {
      const parent = tree.slotOfRow(rowId.slice("detail:".length));
      const index = parent && tree.displayIndexOf(parent.scope, parent.offset);
      return index === undefined ? undefined : index + 1;
    }
    const parentId = children()?.parentOf(rowId);
    if (parentId !== undefined) {
      const line = linesOf(parentId).findIndex((row) => row.rowId === rowId);
      const at = line < 0 ? undefined : indexOf(parentId);
      return at === undefined ? undefined : at + (detailSet.has(parentId) ? 2 : 1) + line;
    }
    // A placeholder (`${scope}#${offset}`): its slot survives the landing (E-45).
    const hash = rowId.lastIndexOf("#");
    const offset = hash < 0 ? Number.NaN : Number(rowId.slice(hash + 1));
    if (!Number.isInteger(offset)) return undefined;
    const scope = rowId.slice(0, hash);
    return tree.displayIndexOf(scope === "root" ? ROOT_PATH_KEY : (scope as PathKey), offset);
  };

  /** Resident rows that are on display (their groups are expanded), in display order. */
  const places: GroupTreeController<TRow>["places"] = () => {
    const at: { index: number; isReady: boolean }[] = [];
    for (const block of tree.cache.blocks(query.rowKey())) {
      const scope = block.key.scope === "root" ? ROOT_PATH_KEY : (block.key.scope as PathKey);
      const start = block.key.blockIndex * tree.blockSize;
      const isReady = block.state === "ready";
      block.rows.forEach((entry, i) => {
        const index = tree.displayIndexOf(scope, start + i);
        if (index === undefined) return;
        at.push({ index, isReady });
        if (entry.kind !== "row") return;
        for (let n = extraRows(entry.id); n > 0; n -= 1) at.push({ index: index + n, isReady });
      });
    }
    return at.sort((a, b) => a.index - b.index);
  };
  const loaded = (): readonly RenderRow<TRow>[] => places().map(({ index }) => rowAt(index)!);
  let detailSet: ReadonlySet<string> = new Set();

  const controller: GroupTreeController<TRow> = {
    tree: () => tree,
    syncChildren: (rowId) => tree.setRowChildren(rowId, extraRows(rowId)),
    inlineChildren(pathKey) {
      const inline = groups.get(pathKey)?.children;
      return inline && (freshInline.has(pathKey) ? inline : "outdated");
    },
    canAsk: (pathKey) => {
      const group = groups.get(pathKey);
      return !group || !misfitOf(group);
    },
    outdateInline: () => freshInline.clear(),
    group: (pathKey) => groups.get(pathKey),
    child() {
      const { expandedGroups, collapsedGroups } = expansion;
      const then = tree.getExpansion();
      return (parent, raw) => {
        const group = adopt(parent, raw);
        const open =
          defaultAt(group.level, then) === "expanded"
            ? !collapsedGroups?.includes(group.id)
            : expandedGroups.includes(group.id);
        const isLocked = open && !group.children && misfitOf(group) !== undefined;
        return { group, pathKey: pathKeyOf(group), open: open && !isLocked };
      };
    },
    isListed: (pathKey) => tree.listOf(pathKey)?.state === "ready",
    isHidden(pathKey) {
      let key = "";
      for (const part of groups.get(pathKey)?.path ?? []) {
        key += encodePathKey([{ field: String(part.field), value: part.key }]);
        if (!tree.isExpanded(key as PathKey)) return true;
      }
      return false;
    },
    update(patch) {
      controller.outdateInline(); // a group in it may be this one
      const group = groups.get(patch.pathKey);
      if (group === undefined) return false;
      const next = {
        ...group,
        ...(patch.rowCount !== undefined ? { rowCount: patch.rowCount as number } : {}),
        ...(patch.aggregates !== undefined
          ? { aggregations: patch.aggregates as GroupRow<TRow>["aggregations"] }
          : {}),
        ...(patch.meta !== undefined ? { meta: patch.meta } : {}),
      };
      if (!tree.applyPatch(patch)) return false;
      // The patch is newer than the count the children came with.
      if (patch.rowCount !== undefined) childReported.delete(patch.pathKey);
      groups.set(patch.pathKey, next);
      return true;
    },
    landGroups,
    landRows,
    releaseInline(evicted) {
      for (const entry of evicted.flatMap((block) => block.rows)) {
        const group = entry.kind === "group" ? groups.get(entry.pathKey) : undefined;
        if (entry.kind !== "group" || group?.children === undefined) continue;
        const { children: _gone, ...rest } = group;
        groups.set(entry.pathKey, rest);
      }
    },
    sweep() {
      for (const pathKey of tree.sweep()) {
        const id = groups.get(pathKey)?.id;
        if (id !== undefined && pathById.get(id) === pathKey) {
          // A saved expansion waits for the group to come back.
          const kept = [expansion.expandedGroups, expansion.collapsedGroups];
          if (kept.some((ids) => ids?.includes(id))) waiting.set(id, pathKeyDepth(pathKey) - 1);
          pathById.delete(id);
        }
        for (const of of [groups, groupRows, childReported, locked]) of.delete(pathKey);
        freshInline.delete(pathKey);
      }
    },

    // GroupedRows
    size: () => tree.size(),
    hasRoot: () => tree.countsOf(ROOT_PATH_KEY)?.childCount !== null,
    rowAt,
    indexOf,
    places,
    loaded,
    row: rowOf,
    patchRow(rowId, patch) {
      controller.outdateInline(); // it may have the old value
      const entry = tree.cache.row(rowId);
      if (entry?.kind !== "row") return undefined;
      const row = patch(entry.row);
      tree.cache.writeRow(rowId, { ...entry, row });
      return row;
    },
    renderRow(rowId) {
      const index = indexOf(rowId);
      const row = index === undefined ? undefined : rowAt(index);
      return row?.rowId === rowId ? row : undefined;
    },
    setDetails(ids) {
      if (ids === details) return;
      const before = detailSet;
      details = ids;
      detailSet = new Set(ids);
      for (const id of before) if (!detailSet.has(id)) controller.syncChildren(id);
      for (const id of ids) if (!before.has(id)) controller.syncChildren(id);
    },

    // GroupTree seam
    expansion: () => expansion,
    assign(next) {
      const previous = expansion;
      bindQuery();
      replace(next);
      return previous;
    },
    changed: () => deps.expansionChanged("bulk"),
    emitIfChanged,
    onGroupByChanged() {
      if (beforeGroupBy !== undefined) emitIfChanged(beforeGroupBy, "api");
      beforeGroupBy = undefined;
    },
    reset(kind) {
      if (kind === "invalidate") {
        controller.revalidate();
        return;
      }
      if (kind === "adapter-swap") {
        // The new adapter may page differently, and its nodes are another data set.
        boundKey = query.rowKey();
        tree = createTree({ defaults: tree.getExpansion().defaults, exceptions: new Set() });
        requeue();
        const ids = details;
        details = [];
        detailSet = new Set();
        controller.setDetails(ids);
        forgetData();
        return;
      }
      if (kind === "query") {
        bindQuery();
        return;
      }
      tree.clear();
      requeue();
      forgetData();
    },
    revalidate() {
      tree.markAllStale();
      controller.outdateInline();
    },
    dispose() {
      tree.clear();
      waiting.clear();
      forgetData();
    },
    api: {
      toggleGroup(groupId) {
        const guard = notDestroyed();
        if (guard) return guard;
        const pathKey = pathById.get(groupId) ?? pathById.get(currentId(groupId));
        const group = pathKey === undefined ? undefined : groups.get(pathKey);
        if (pathKey === undefined || group === undefined) {
          return invalid(`toggleGroup: group "${groupId}" is not in the loaded window.`);
        }
        const expand = !tree.isExpanded(pathKey);
        if (expand && locked.has(pathKey)) {
          return invalid(`The rows of this group cannot be read. ${misfitOf(group)}`);
        }
        const previous = expansion;
        tree.toggle(pathKey, expand);
        const byDefault = defaultAt(group.level) === "expanded";
        const without = (ids: readonly string[]) => ids.filter((id) => id !== group.id);
        const expanded = without(expansion.expandedGroups);
        const collapsed = without(expansion.collapsedGroups ?? []);
        if (expand && !byDefault) expanded.push(group.id);
        if (!expand && byDefault) collapsed.push(group.id);
        publish(expanded, collapsed);
        emitIfChanged(previous, "api");
        deps.expansionChanged("single");
        return ok(undefined);
      },
      setGroupExpansion(ids) {
        const guard = notDestroyed();
        if (guard) return guard;
        const previous = expansion;
        replace({ expandedGroups: ids });
        if (emitIfChanged(previous, "api")) deps.expansionChanged("bulk");
        return ok(undefined);
      },
      expandAllGroups: (level) => setAll("expanded", level),
      collapseAllGroups: (level) => setAll("collapsed", level),
      _groupedRowCount: () => tree.ariaRowCount({ h: 0, d: 0, k: 0 }),
      _parentGroupId(rowId) {
        const own = pathById.get(rowId);
        const scope = own === undefined ? tree.slotOfRow(rowId)?.scope : parentPathKey(own);
        return scope === undefined ? undefined : groups.get(scope)?.id;
      },
    },
  };

  const notDestroyed = (): AdapterResult<void> | undefined =>
    deps.isDestroyed() ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;

  const setAll = (value: ExpansionDefault, level: number | undefined): AdapterResult<void> => {
    const guard = notDestroyed();
    if (guard) return guard;
    if (level !== undefined && (!Number.isInteger(level) || level < 0)) {
      return invalid("A group level must be an integer >= 0.");
    }
    const previous = expansion;
    if (value === "expanded") tree.expandAll(level);
    else tree.collapseAll(level);
    const keep = (ids: readonly string[]) =>
      level === undefined ? [] : ids.filter((id) => levelOf(id) !== level);
    const expanded = keep(expansion.expandedGroups);
    const collapsed = keep(expansion.collapsedGroups ?? []);
    const kept = new Set([...expanded, ...collapsed]);
    for (const id of waiting.keys()) if (!kept.has(id)) waiting.delete(id);
    publish(expanded, collapsed);
    if (emitIfChanged(previous, "api")) deps.expansionChanged("bulk");
    return ok(undefined);
  };

  replace(deps.initialExpansion ?? {});
  return controller;
};
