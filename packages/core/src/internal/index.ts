/**
 * No promise: anything here may change or go in any release, also in a patch, and no changelog says so.
 *
 * `@bmesh/core/internal` holds the parts of the engine and what the other packages of bmesh need of core. An app and
 * the author of an adapter need nothing of it: what they use is in `@bmesh/core`. Both entries share their modules, so
 * a grid made with one is known to the other.
 *
 * @module
 */
export type { DisplayRows, InternalGridApi } from "../grid/internal-grid-api";
/** Pure vertical virtualizer: row offsets, a scaled scroll domain above 10,000,000 px and scroll anchoring (INV-24). */
export {
  DEFAULT_SCALE_THRESHOLD_PX,
  createHeightModel,
  createVirtualizer,
} from "../virtualizer/virtualizer";
export type {
  Anchor,
  CreateHeightModelOptions,
  CreateVirtualizerOptions,
  HeightModel,
  VirtualWindow,
  Virtualizer,
} from "../virtualizer/virtualizer";
/**
 * Pure block cache (D-7): slices keyed by `(canonicalQueryKey, scope, blockIndex)` with epochs (INV-3), pinning, LRU,
 * stale marks and eviction that keeps INV-8. No timers, no adapter calls.
 */
export {
  blockIndexOf,
  blockRange,
  blocksForWindow,
  createBlockCache,
  keepAliveSet,
  prefetchBlocks,
  resolveBlockCachePolicy,
} from "../fetch/block-cache";
export type {
  Block,
  BlockCache,
  BlockCacheCounters,
  BlockKey,
  BlockRange,
  BlockScope,
  BlockSettleOutcome,
  BlockState,
  BlocksForWindowInput,
  CreateBlockCacheOptions,
  PrefetchDirection,
  ResolveBlockCachePolicyContext,
} from "../fetch/block-cache";
/** Pure group tree (D-9): the tree that every grouped grid runs on. */
export { createGroupTree, groupTreeAriaRowIndex, isExpandedIn } from "../group-tree/group-tree";
export type {
  CreateGroupTreeOptions,
  ExpansionState,
  GroupTree,
  GroupTreeAriaBands,
  GroupTreeDisplayRow,
  GroupTreeEntry,
  GroupTreeNodeInput,
  GroupTreeWindowBlock,
} from "../group-tree/group-tree";
export { createLifecycleMachine, lifecycleError } from "../lifecycle/lifecycle";
export type { LifecycleMachine } from "../lifecycle/lifecycle";
export {
  createAdapterChurnDetector,
  createDiagnostics,
  createNoOpQueryChangeDetector,
} from "../diagnostics/diagnostics";
export type { DiagnosticsController, TrackedRequest } from "../diagnostics/diagnostics";
/** The state of one row, for the row components of a shell. */
export { createRowStateChannel } from "../store/row-state";
export type { RowStateChannel, RowStateExtras } from "../store/row-state";
/** The hosts that a shell attaches to a grid. An app asks `geometryOf`, `densityOf`, `interactionOf`, `editSeamsOf`. */
export { createGeometryHost, sameLayout } from "../geometry/geometry-host";
export { createDensityHost } from "../view/density";
export { resolveInteractionOptions } from "../interaction/interaction-options";
export { createInteractionHost } from "../interaction/open-row";
export { attachedEditSeamsOf, createEditSeams } from "../editing/edit-seams";
/** The seam of the child rows, which the edit channel stands in front of. */
export { noChildRowsApi } from "../rows/child-rows-model";
export type { BlockWalk, ChildRows, ChildRowsDeps, ListRowsDeps } from "../rows/child-rows-model";
/** The texts of the grid and of the ready-made controls. */
export { gridMessages, shellMessages } from "../i18n/messages";
export type { GridMessageKey, ShellMessageKey } from "../i18n/messages";
export {
  formatGridMessage,
  formatSelectionMessage,
  formatShellMessage,
  resolveGridMessage,
  resolverOf,
} from "../i18n/resolve-message";
/** Helpers of the packages. */
export { differingFacts } from "../columns/column-facts";
export { rowsAboveOf } from "../columns/column-groups-model";
export { normalizeColumns } from "../grid/column-normalization";
export { enumLabel } from "../grid/default-format-value";
export { computeRenderRowMetrics } from "../grid/render-row";
export type { RenderRowHeightGetter } from "../grid/render-row";
export { deepValueEquals } from "../grid/state-codec";
export { formatTotalIn } from "../totals/format-total";
export { measureText } from "../values/measure-text";
/** A grid in a shadow root: the focus, the direction and the events that a page does not tell. */
export { activeElementOf, isRtlAt, listenAround, rootsOf } from "../geometry/roots";
