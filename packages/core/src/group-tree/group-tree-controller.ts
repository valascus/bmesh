/**
 * Group tree controller (phase v2-04 stream a2): binds the pure `group-tree.ts` to one grid.
 *
 * Owns the tree instance, the expansion state behind the public group ids, and the render rows of
 * the grouped index space. It never fetches: `fetch/group-fetch.ts` reads `tree()` and feeds
 * responses back through `landGroups` / `landRows`.
 *
 * Public ids. The grid's group ids (`GroupRow.id`, `RenderRow.rowId`, `GridState.expandedGroups`)
 * are the adapter's and stay opaque; the tree is keyed by `PathKey`. An id saved for a group that
 * is not loaded waits in `waiting` and becomes a tree exception when the group arrives.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { GroupClause } from "../adapter/query";
import type { BlockSettleOutcome } from "../fetch/block-cache";
import { buildGroupScopeFilter } from "../grid/group-scope";
import { stringArraysEqual, uniqueStrings } from "../grid/internal/equality";
import type {
  GridContext,
  GroupedRows,
  GroupExpansion,
  GroupTree,
  QueryController,
} from "../grid/internal/seams";
import { getDetailRowId, type GroupRenderRow, type RenderRow } from "../grid/render-row";
import {
  groupKeyId,
  type GroupChildren,
  type GroupRow,
  type GroupScopePart,
} from "../grouping/group-rows";
import { deepValueEquals } from "../grid/state-codec";
import type { ChildRows } from "../rows/child-rows";
import {
  createGroupTreeCore,
  type ExpansionDefault,
  type ExpansionState,
  type GroupTreeCore,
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
  readonly ctx: Pick<GridContext<TRow>, "adapter" | "events" | "diagnostics" | "getRowId">;
  readonly query: Pick<QueryController<TRow>, "rowKey" | "committed" | "isGrouped">;
  /** Block geometry of the current adapter. */
  blockSize(): number;
  readonly maxBlocks: number;
  readonly retained: (rowId: string) => boolean;
  readonly initialExpansion?: Partial<GroupExpansion> | undefined;
  /** A row that was already loaded came back as a new object: its mounted cells must repaint. */
  rowReplaced(rowId: string, previous: TRow, next: TRow): void;
  readonly children?: (() => ChildRows<TRow>) | undefined;
  isDestroyed(): boolean;
  /**
   * The expansion changed: publish the rows and load what became visible. `single` = one group was
   * toggled, so the publication may wait up to a frame for its first block.
   */
  expansionChanged(kind: "single" | "bulk"): void;
}

export interface GroupTreeController<TRow> extends GroupTree<TRow>, GroupedRows<TRow> {
  tree(): GroupTreeCore<TRow, GroupRow<TRow>>;
  /** The rows under a parent changed: resize its slot. */
  syncChildren(parentId: string): void;
  /** Children the adapter delivered inline with the group; they need no request. */
  inlineChildren(pathKey: PathKey): GroupChildren<TRow> | undefined;
  /** The group row at a path key (`undefined` for the root or an unknown group). */
  group(pathKey: PathKey): GroupRow<TRow> | undefined;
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
  ): BlockSettleOutcome;
  landRows(
    scope: PathKey,
    blockIndex: number,
    epoch: number,
    rows: readonly TRow[],
    rowCount: number,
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
  (stringArraysEqual(a.expandedGroups, b.expandedGroups) &&
    stringArraysEqual(a.collapsedGroups ?? [], b.collapsedGroups ?? []) &&
    stringArraysEqual(a.expansionDefaults ?? COLLAPSED, b.expansionDefaults ?? COLLAPSED));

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
  /** Ids (expanded or collapsed) whose group has not been loaded yet. */
  const waiting = new Set<string>();
  let expansion: GroupExpansion = { expandedGroups: [] };

  const createTree = (state?: ExpansionState): GroupTreeCore<TRow, GroupRow<TRow>> =>
    createGroupTreeCore<TRow, GroupRow<TRow>>({
      groupBy: fieldsOf(query.committed().groupBy),
      getRowId: ctx.getRowId,
      blockSize: deps.blockSize(),
      maxBlocks: deps.maxBlocks,
      retained: deps.retained,
      queryKey: query.rowKey(),
      ...(state !== undefined ? { expansion: state } : {}),
      isSentinel: (input) =>
        (input.meta as { readonly meta?: { readonly sentinel?: unknown } } | undefined)?.meta
          ?.sentinel === true,
    });
  let tree = createTree();

  // ─── Expansion ───────────────────────────────────────────────────────────────
  const defaultAt = (level: number): ExpansionDefault => {
    const { defaults } = tree.getExpansion();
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

  /** Replaces the whole expansion; ids of groups that are not loaded wait for them. */
  const replace = (next: Partial<GroupExpansion>): void => {
    const expanded = uniqueStrings(next.expandedGroups ?? []);
    const collapsed = uniqueStrings(next.collapsedGroups ?? []);
    const defaults =
      next.expansionDefaults !== undefined && next.expansionDefaults.length > 0
        ? next.expansionDefaults
        : COLLAPSED;
    const exceptions = new Set<PathKey>();
    waiting.clear();
    const add = (id: string, exceptionUnder: ExpansionDefault): void => {
      const pathKey = pathById.get(id);
      if (pathKey === undefined) {
        waiting.add(id);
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
    pathById.clear();
    childReported.clear();
    groupRows.clear();
    dataRows.clear();
  };

  /** Ids of loaded groups go back to `waiting` before the nodes are dropped. */
  const requeue = (): void => {
    for (const id of expansion.expandedGroups) waiting.add(id);
    for (const id of expansion.collapsedGroups ?? []) waiting.add(id);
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
      const keep = (ids: readonly string[]) => ids.filter((id) => groupIdLevel(id) < lowest);
      const expanded = keep(expansion.expandedGroups);
      const collapsed = keep(expansion.collapsedGroups ?? []);
      waiting.clear();
      publish(expanded, collapsed);
    }
    tree.setQueryKey(query.rowKey());
    tree.clear();
    requeue();
    forgetData();
  };

  // ─── Landing ─────────────────────────────────────────────────────────────────
  /** Rebases a child-query answer (levels and ids relative to it) onto the parent group. */
  const adopt = (parent: GroupRow<TRow> | undefined, group: GroupRow<TRow>): GroupRow<TRow> => {
    const level = parent === undefined ? 0 : parent.level + 1;
    if (group.level === level && group.path.length === level + 1) return group;
    const path: GroupScopePart<TRow>[] = [
      ...(parent?.path ?? []),
      { field: group.field as GroupScopePart<TRow>["field"], key: group.key },
    ];
    const part = `${String(group.field)}:${groupKeyId(group.key)}`;
    return {
      ...group,
      level,
      path,
      id: parent === undefined ? `group:${part}` : `${parent.id}|${part}`,
    };
  };
  const pathKeyOf = (group: GroupRow<TRow>): PathKey =>
    encodePathKey(group.path.map((part) => ({ field: String(part.field), value: part.key })));

  const landGroups: GroupTreeController<TRow>["landGroups"] = (
    scope,
    blockIndex,
    epoch,
    items,
    childCount,
  ) => {
    const parent = groups.get(scope);
    const adopted = items.map((item) => adopt(parent, item));
    const keys = adopted.map(pathKeyOf);
    if (waiting.size > 0) adopted.forEach((group, i) => settleWaiting(group.id, keys[i]!));
    const outcome = tree.resolveGroups(
      scope,
      blockIndex,
      epoch,
      adopted.map((group) => ({
        key: { field: String(group.field), value: group.key },
        rowCount: (group.rowCount as number | null | undefined) ?? null,
        meta: group,
        ...(group.children?.kind === "groups"
          ? { childCount: group.children.groups.length }
          : group.childCount !== undefined
            ? { childCount: group.childCount }
            : {}),
      })),
      { childCount },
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
      // New inline children replace the blocks seeded from the old ones.
      if (group.children !== undefined && previous !== undefined) {
        tree.cache.markScopeStale(query.rowKey(), pathKey);
      }
      // The children's own total wins when it is as new as this answer, and stands in for a count
      // the adapter does not send. An old 0 becomes unknown, so that the group can grow again.
      const reported = childReported.get(pathKey);
      if (reported === undefined) return;
      const own = isLeafScope(pathKey)
        ? group.rowCount
        : (group.childCount ??
          (group.children?.kind === "groups" ? group.children.groups.length : undefined));
      if (reported.epoch === epoch) setCount(pathKey, reported.count);
      else if (typeof own !== "number") setCount(pathKey, reported.count || null);
    });
    if (scope !== ROOT_PATH_KEY) childReported.set(scope, { count: childCount, epoch });
    return outcome;
  };

  const isLeafScope = (pathKey: PathKey): boolean =>
    pathKeyDepth(pathKey) === tree.getGroupBy().length;
  const setCount = (pathKey: PathKey, count: number | null): void =>
    tree.setNodeCounts(pathKey, isLeafScope(pathKey) ? { rowCount: count } : { childCount: count });

  const rowOf = (rowId: string): TRow | undefined => {
    const slot = tree.slotOfRow(rowId);
    if (slot === undefined) return undefined;
    const block = tree.cache.get({
      queryKey: query.rowKey(),
      scope: slot.scope === ROOT_PATH_KEY ? "root" : slot.scope,
      blockIndex: Math.floor(slot.offset / tree.blockSize),
    });
    const entry = block?.rows[slot.offset % tree.blockSize];
    return entry?.kind === "row" ? entry.row : undefined;
  };

  const landRows: GroupTreeController<TRow>["landRows"] = (
    scope,
    blockIndex,
    epoch,
    rows,
    rowCount,
  ) => {
    const replaced = rows.flatMap((next) => {
      const id = ctx.getRowId(next);
      const previous = rowOf(id);
      return previous !== undefined && previous !== next ? [{ id, previous, next }] : [];
    });
    const outcome = tree.resolveRows(scope, blockIndex, epoch, rows, { rowCount });
    if (outcome !== "applied") return outcome;
    for (const { id, previous, next } of replaced) deps.rowReplaced(id, previous, next);
    childReported.set(scope, { count: rowCount, epoch });
    return outcome;
  };

  // ─── Render rows ─────────────────────────────────────────────────────────────
  const groupRows = new Map<PathKey, GroupRenderRow<TRow>>();
  const dataRows = new Map<string, Exclude<RenderRow<TRow>, GroupRenderRow<TRow>>>();
  let details: readonly string[] = [];

  const groupRenderRow = (
    pathKey: PathKey,
    expanded: boolean,
    scope: PathKey,
    offset: number,
  ): GroupRenderRow<TRow> => {
    const group = groups.get(pathKey)!;
    const posInSet = offset + 1;
    const setSize = tree.countsOf(scope)?.childCount ?? undefined;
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
    const info = deps.children?.().info(rowId, row);
    const cached = dataRows.get(rowId);
    if (
      cached?.kind === "data" &&
      cached.row === row &&
      cached.level === level &&
      cached.posInSet === posInSet &&
      cached.setSize === setSize &&
      cached.tree === info
    ) {
      return cached;
    }
    return remember({
      kind: "data",
      rowId,
      row,
      level,
      posInSet,
      ...(setSize !== undefined ? { setSize } : {}),
      ...(info !== undefined ? { tree: info } : {}),
    });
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
      // Under the row: its detail row, then its child rows.
      const detail = detailSet.has(at.rowId);
      if (!detail || at.childIndex > 1) {
        return deps.children!().below(at.rowId, at.level)[at.childIndex - (detail ? 2 : 1)];
      }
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
    const failed =
      at.offset !== undefined &&
      tree.cache.stateOf({
        queryKey: query.rowKey(),
        scope: at.scope,
        blockIndex: Math.floor(at.offset / tree.blockSize),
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
    const child = deps.children?.().find(rowId);
    if (child !== undefined) {
      const at = indexOf(child.row.parentRowId);
      const detail = detailSet.has(child.row.parentRowId) ? 1 : 0;
      return at === undefined ? undefined : at + 1 + detail + child.index;
    }
    // A placeholder (`${scope}#${offset}`): its slot survives the landing (E-45).
    const hash = rowId.lastIndexOf("#");
    const offset = hash < 0 ? Number.NaN : Number(rowId.slice(hash + 1));
    if (!Number.isInteger(offset)) return undefined;
    const scope = rowId.slice(0, hash);
    return tree.displayIndexOf(scope === "root" ? ROOT_PATH_KEY : (scope as PathKey), offset);
  };

  /** Resident rows that are on display (their groups are expanded), in display order. */
  const loaded = (): readonly RenderRow<TRow>[] => {
    const at: number[] = [];
    for (const block of tree.cache.blocks(query.rowKey())) {
      const scope = block.key.scope === "root" ? ROOT_PATH_KEY : (block.key.scope as PathKey);
      const start = block.key.blockIndex * tree.blockSize;
      block.rows.forEach((entry, i) => {
        const index = tree.displayIndexOf(scope, start + i);
        if (index === undefined) return;
        at.push(index);
        if (entry.kind !== "row") return;
        const extra =
          (detailSet.has(entry.id) ? 1 : 0) +
          (deps.children?.().below(entry.id, 0).length ?? 0);
        for (let n = 1; n <= extra; n += 1) at.push(index + n);
      });
    }
    at.sort((a, b) => a - b);
    return at.map((index) => rowAt(index)!);
  };
  let detailSet: ReadonlySet<string> = new Set();
  /** Rows under a data row in its slot; `null` while they load (size not exact). */
  const syncChildren = (rowId: string): void => {
    const children = deps.children?.();
    const detail = detailSet.has(rowId) ? 1 : 0;
    tree.setRowChildren(
      rowId,
      children?.loading(rowId) && detail === 0
        ? null
        : detail + (children?.below(rowId, tree.getGroupBy().length).length ?? 0),
    );
  };

  const controller: GroupTreeController<TRow> = {
    tree: () => tree,
    syncChildren,
    inlineChildren: (pathKey) => groups.get(pathKey)?.children,
    group: (pathKey) => groups.get(pathKey),
    isHidden(pathKey) {
      let key = "";
      for (const part of groups.get(pathKey)?.path ?? []) {
        key += encodePathKey([{ field: String(part.field), value: part.key }]);
        if (!tree.isExpanded(key as PathKey)) return true;
      }
      return false;
    },
    update(patch) {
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
      if (!tree.applyPatch({ ...patch, meta: next }).applied) return false;
      groups.set(patch.pathKey, next);
      return true;
    },
    landGroups,
    landRows,

    // GroupedRows
    size: () => tree.size(),
    hasRoot: () => tree.countsOf(ROOT_PATH_KEY)?.childCount !== null,
    rowAt,
    indexOf,
    loaded,
    row: rowOf,
    renderRow(rowId) {
      const index = indexOf(rowId);
      const row = index === undefined ? undefined : rowAt(index);
      return row?.rowId === rowId ? row : undefined;
    },
    setDetails(ids) {
      if (ids === details) return;
      const next = new Set(ids);
      const before = detailSet;
      details = ids;
      detailSet = next;
      for (const id of new Set([...before, ...next])) {
        if (before.has(id) !== next.has(id)) syncChildren(id);
      }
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
      // Blocks without rows (empty or failed) cannot show anything stale: load them again, so a
      // group or the group list can grow from 0.
      for (const block of tree.cache.blocks(query.rowKey())) {
        if (block.rows.length === 0) tree.cache.remove(block.key);
      }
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
        const pathKey = pathById.get(groupId);
        const group = pathKey === undefined ? undefined : groups.get(pathKey);
        if (pathKey === undefined || group === undefined) {
          return err(
            gridError("validation", `toggleGroup: group "${groupId}" is not in the loaded window.`),
          );
        }
        const expand = !tree.isExpanded(pathKey);
        if (expand && !group.children && ctx.adapter().getGroupChildren === undefined) {
          const scoped = buildGroupScopeFilter(query.committed().filter, group.path);
          if (!scoped.ok) return scoped;
        }
        const previous = expansion;
        tree.toggle(pathKey, expand);
        const byDefault = defaultAt(group.level) === "expanded";
        const without = (ids: readonly string[]) => ids.filter((id) => id !== groupId);
        const expanded = without(expansion.expandedGroups);
        const collapsed = without(expansion.collapsedGroups ?? []);
        if (expand && !byDefault) expanded.push(groupId);
        if (!expand && byDefault) collapsed.push(groupId);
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
      return err(gridError("validation", "A group level must be an integer >= 0."));
    }
    const previous = expansion;
    if (value === "expanded") tree.expandAll(level);
    else tree.collapseAll(level);
    const keep = (ids: readonly string[]) =>
      level === undefined ? [] : ids.filter((id) => groupIdLevel(id) !== level);
    const expanded = keep(expansion.expandedGroups);
    const collapsed = keep(expansion.collapsedGroups ?? []);
    const kept = new Set([...expanded, ...collapsed]);
    for (const id of waiting) if (!kept.has(id)) waiting.delete(id);
    publish(expanded, collapsed);
    if (emitIfChanged(previous, "api")) deps.expansionChanged("bulk");
    return ok(undefined);
  };

  replace(deps.initialExpansion ?? {});
  return controller;
};
