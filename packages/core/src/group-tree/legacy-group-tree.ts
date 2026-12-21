/**
 * The legacy group tree behind the `GroupTree` seam (phase v2-01 §1, stream a): group
 * expansion, the child-group cache and in-flight child requests, and the expansions deferred
 * while the grid is not running (INV-2: a stopped grid records the expansion; `start()` loads it).
 *
 * The pure path-keyed tree in `group-tree.ts` replaces this module later (P4); the seam stays
 * in `grid/internal/seams.ts`.
 */
import type { GetRowsResult } from "../adapter/adapter";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { Query } from "../adapter/query";
import type { FetchOutcome } from "../diagnostics/fetch-reason";
import { buildGroupScopeFilter, remainingGroupClauses } from "../grid/group-scope";
import { groupClausesPrefix, stringArraysEqual } from "../grid/internal/equality";
import type {
  BlockCacheView,
  FetchScheduler,
  GridContext,
  GroupTree,
  QueryController,
} from "../grid/internal/seams";
import { canonicalizeQuery } from "../grid/query-key";
import type { GroupChildren, GroupRow } from "../grouping/group-rows";

export interface LegacyGroupTreeDeps<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "events" | "diagnostics">;
  readonly cache: BlockCacheView<TRow>;
  readonly query: Pick<QueryController<TRow>, "rowKey" | "committed">;
  readonly fetch: Pick<FetchScheduler<TRow>, "request">;
  readonly maxRowsPerRequest: number;
  readonly initialExpanded?: readonly string[] | undefined;
  /** INV-2: only a running grid fetches children. */
  isRunning(): boolean;
  isDestroyed(): boolean;
  /** Recomputes the cached grouped entries' lengths/ids after an expansion change. */
  refreshMetadata(): void;
  /** Refreshes the projection runtime from the cache and republishes the window. */
  reproject(): void;
}

const fetchOutcome = <TRow>(result: GetRowsResult<TRow>): FetchOutcome =>
  result.ok ? "ok" : result.error.kind === "aborted" ? "aborted" : "error";
const staleOutcome = <TRow>(result: GetRowsResult<TRow>): FetchOutcome =>
  !result.ok && result.error.kind === "aborted" ? "aborted" : "stale-dropped";

const findGroupInGroups = <TRow>(
  groups: readonly GroupRow<TRow>[],
  groupId: string,
): GroupRow<TRow> | undefined => {
  for (const group of groups) {
    if (group.id === groupId) return group;
    if (group.children?.kind === "groups") {
      const found = findGroupInGroups(group.children.groups, groupId);
      if (found) return found;
    }
  }
  return undefined;
};

const collectGroupIds = <TRow>(
  groups: readonly GroupRow<TRow>[],
  ids: Set<string>,
  groupsWithLoadedChildren: Set<string>,
): void => {
  for (const group of groups) {
    ids.add(group.id);
    if (group.children) groupsWithLoadedChildren.add(group.id);
    if (group.children?.kind === "groups") {
      collectGroupIds(group.children.groups, ids, groupsWithLoadedChildren);
    }
  }
};

const parentGroupId = (groupId: string): string | undefined => {
  const lastSeparator = groupId.lastIndexOf("|");
  if (lastSeparator === -1) return undefined;
  return groupId.slice(0, lastSeparator);
};

const shouldKeepExpandedGroupId = (
  groupId: string,
  loadedGroupIds: ReadonlySet<string>,
  groupsWithLoadedChildren: ReadonlySet<string>,
): boolean => {
  if (loadedGroupIds.has(groupId)) return true;
  let ancestor = parentGroupId(groupId);
  while (ancestor !== undefined) {
    if (groupsWithLoadedChildren.has(ancestor)) return false;
    if (loadedGroupIds.has(ancestor)) return true;
    ancestor = parentGroupId(ancestor);
  }
  return false;
};

export const createLegacyGroupTree = <TRow>(deps: LegacyGroupTreeDeps<TRow>): GroupTree<TRow> => {
  const { ctx, cache, query } = deps;
  const { events, diagnostics } = ctx;
  let expandedGroups: readonly string[] = [...(deps.initialExpanded ?? [])];
  /** Bumped whenever cached group objects gain children in place (attachGroupChildren). */
  let groupChildrenVersion = 0;
  const childGroupCache = new Map<string, GroupChildren<TRow>>();
  /** Group expansions requested while not running (INV-2); loaded on start(). */
  const deferredGroupLoads = new Map<
    string,
    { group: GroupRow<TRow>; childQuery: Query<TRow>; cacheKey: string }
  >();
  const childGroupInFlight = new Map<string, AbortController>();
  const abortChildGroupRequests = (): void => {
    childGroupInFlight.forEach((controller) => controller.abort());
    childGroupInFlight.clear();
  };

  const ensureNotDestroyed = (): AdapterResult<void> | undefined =>
    deps.isDestroyed() ? err(gridError("lifecycle", "Grid has been destroyed.")) : undefined;

  const pruneExpandedGroupsToLoadedGroups = (): void => {
    if (expandedGroups.length === 0) return;
    const loadedGroupIds = new Set<string>();
    const groupsWithLoadedChildren = new Set<string>();
    let sawGroups = false;
    cache.forEach(query.rowKey(), (_rangeKey, entry) => {
      if (entry.state !== "success" || !entry.groups) return;
      sawGroups = true;
      collectGroupIds(entry.groups, loadedGroupIds, groupsWithLoadedChildren);
    });
    if (!sawGroups) return;
    const previousExpandedGroups = expandedGroups;
    expandedGroups = expandedGroups.filter((groupId) =>
      shouldKeepExpandedGroupId(groupId, loadedGroupIds, groupsWithLoadedChildren),
    );
    if (stringArraysEqual(previousExpandedGroups, expandedGroups)) return;
    events.groupExpansionChange.emit({
      expandedGroups,
      previousExpandedGroups,
      source: "state",
    });
    deps.refreshMetadata();
  };

  const findCachedGroup = (groupId: string): GroupRow<TRow> | undefined => {
    let found: GroupRow<TRow> | undefined;
    cache.forEach(query.rowKey(), (_rangeKey, entry) => {
      if (found || entry.state !== "success" || !entry.groups) return;
      found = findGroupInGroups(entry.groups, groupId);
    });
    return found;
  };

  const emitGroupExpansionIfChanged = (
    previousExpandedGroups: readonly string[],
    source: "api" | "state",
  ): void => {
    if (stringArraysEqual(previousExpandedGroups, expandedGroups)) return;
    events.groupExpansionChange.emit({
      expandedGroups,
      previousExpandedGroups,
      source,
    });
  };

  const childCacheKey = (groupId: string, childQuery: Query<TRow>): AdapterResult<string> => {
    const key = canonicalizeQuery(childQuery);
    if (!key.ok) return key;
    return ok(`${query.rowKey()}|${groupId}|${key.value}`);
  };

  const attachGroupChildren = (groupId: string, children: GroupChildren<TRow>): boolean => {
    const group = findCachedGroup(groupId);
    if (!group) return false;
    group.children = children;
    groupChildrenVersion += 1;
    return true;
  };

  const loadGroupChildren = (
    group: GroupRow<TRow>,
    childQuery: Query<TRow>,
    cacheKey: string,
  ): void => {
    if (childGroupInFlight.has(cacheKey)) return;
    const controller = new AbortController();
    childGroupInFlight.set(cacheKey, controller);
    const requestForViewKey = query.rowKey();
    const { request, result: pending } = deps.fetch.request(
      {
        reason: { kind: "group-expand", pathKey: group.id },
        queryKey: requestForViewKey,
        scope: group.id,
        block: childQuery.range.kind === "offset" ? childQuery.range.offset : null,
        priority: "group-expand",
        dedupeKey: cacheKey,
      },
      childQuery,
      controller.signal,
    );
    void pending.then((result) => {
      if (childGroupInFlight.get(cacheKey) === controller) childGroupInFlight.delete(cacheKey);
      const stale =
        deps.isDestroyed() || controller.signal.aborted || requestForViewKey !== query.rowKey();
      diagnostics.endRequest(request, stale ? staleOutcome(result) : fetchOutcome(result));
      if (stale) return;
      if (!result.ok) {
        events.diagnostic.emit({
          kind: "query-result-dropped-stale",
          details: { viewQueryKey: requestForViewKey, rangeKey: cacheKey },
        });
        return;
      }
      const response = result.value;
      const expectsGrouped = !!childQuery.groupBy?.length;
      if (expectsGrouped && response.kind !== "grouped") return;
      if (!expectsGrouped && response.kind !== "flat") return;
      const children: GroupChildren<TRow> =
        response.kind === "grouped"
          ? { kind: "groups", groups: response.groups }
          : { kind: "rows", rows: response.rows };
      childGroupCache.set(cacheKey, children);
      if (!expandedGroups.includes(group.id)) return;
      if (attachGroupChildren(group.id, children)) {
        pruneExpandedGroupsToLoadedGroups();
        deps.reproject();
      }
    });
  };

  const groupTree: GroupTree<TRow> = {
    expanded: () => expandedGroups,
    version: () => groupChildrenVersion,
    findLoaded: (id) => findCachedGroup(id),
    prune: () => pruneExpandedGroupsToLoadedGroups(),
    onGroupByChanged(prev, next) {
      const previousExpandedGroups = expandedGroups;
      if (!groupClausesPrefix(prev, next)) expandedGroups = [];
      emitGroupExpansionIfChanged(previousExpandedGroups, "api");
    },
    setExpanded(ids, source) {
      const previousExpandedGroups = expandedGroups;
      expandedGroups = [...ids];
      emitGroupExpansionIfChanged(previousExpandedGroups, source);
    },
    assign(ids) {
      const previousExpandedGroups = expandedGroups;
      expandedGroups = ids;
      return previousExpandedGroups;
    },
    start() {
      for (const [groupId, pending] of deferredGroupLoads) {
        if (expandedGroups.includes(groupId) && !childGroupCache.has(pending.cacheKey)) {
          loadGroupChildren(pending.group, pending.childQuery, pending.cacheKey);
        }
      }
      deferredGroupLoads.clear();
    },
    halt: () => abortChildGroupRequests(),
    reset(kind) {
      childGroupCache.clear();
      // On an adapter swap `haltActivity` has already aborted the group requests.
      if (kind !== "adapter-swap") abortChildGroupRequests();
    },
    dispose: () => deferredGroupLoads.clear(),
    api: {
      toggleGroup(groupId) {
        const guard = ensureNotDestroyed();
        if (guard) return guard;
        const group = findCachedGroup(groupId);
        if (!group) {
          return err(
            gridError("validation", `toggleGroup: group "${groupId}" is not in the loaded window.`),
          );
        }
        const previousExpandedGroups = expandedGroups;
        if (expandedGroups.includes(groupId)) {
          expandedGroups = expandedGroups.filter((id) => id !== groupId);
          emitGroupExpansionIfChanged(previousExpandedGroups, "api");
          deps.reproject();
          return ok(undefined);
        }

        if (group.children) {
          expandedGroups = [...expandedGroups, groupId];
          emitGroupExpansionIfChanged(previousExpandedGroups, "api");
          deps.reproject();
          return ok(undefined);
        }

        const committed = query.committed();
        const remainingGroups = remainingGroupClauses(committed.groupBy, group.level);
        const childQuery: Query<TRow> = {
          range: { kind: "offset", offset: 0, limit: deps.maxRowsPerRequest },
          groupBy: remainingGroups,
          ...(committed.sort !== undefined ? { sort: committed.sort } : {}),
          ...(committed.aggregations !== undefined ? { aggregations: committed.aggregations } : {}),
        };
        const scopedFilter = buildGroupScopeFilter(committed.filter, group.path);
        if (!scopedFilter.ok) return scopedFilter;
        if (scopedFilter.value !== undefined) childQuery.filter = scopedFilter.value;
        const cacheKey = childCacheKey(groupId, childQuery);
        if (!cacheKey.ok) return cacheKey;
        expandedGroups = [...expandedGroups, groupId];
        emitGroupExpansionIfChanged(previousExpandedGroups, "api");
        const cachedChildren = childGroupCache.get(cacheKey.value);
        if (cachedChildren) {
          attachGroupChildren(groupId, cachedChildren);
          pruneExpandedGroupsToLoadedGroups();
          deps.reproject();
          return ok(undefined);
        }
        deps.reproject();
        // INV-2: a created/stopped grid records the expansion but never fetches; start() loads it.
        if (deps.isRunning()) loadGroupChildren(group, childQuery, cacheKey.value);
        else deferredGroupLoads.set(groupId, { group, childQuery, cacheKey: cacheKey.value });
        return ok(undefined);
      },
      setGroupExpansion(expanded) {
        const guard = ensureNotDestroyed();
        if (guard) return guard;
        groupTree.setExpanded(expanded, "api");
        return ok(undefined);
      },
    },
  };
  return groupTree;
};
