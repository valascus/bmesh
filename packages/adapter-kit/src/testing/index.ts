/**
 * Test-only surface for `@bgrid/adapter-kit`. Re-exports the capability-gated
 * adapter-contract suite and the reusable Hono fixture server (both live in
 * `@bgrid/core/testing`, T0.5) so adapter authors can validate their adapter
 * against the bare `Adapter` contract and an in-process HTTP fixture without
 * reaching into `@bgrid/core` internals. Never imported by the runtime entry.
 */
export { adapterContract, contractColumns, contractRows } from "@bgrid/core/testing";
export type { AdapterContractOptions, ContractRow } from "@bgrid/core/testing";
export { createContractServer } from "@bgrid/core/testing";
export type {
  ContractServer,
  ContractServerOptions,
  LoadFilter,
  LoadGroupDescriptor,
  LoadGroupItem,
  LoadOptions,
  LoadResultObject,
  LoadSortDescriptor,
  LoadSummaryDescriptor,
  RestGroupEnvelope,
  RestRowsRequest,
  RestRowsResponse,
} from "@bgrid/core/testing";
