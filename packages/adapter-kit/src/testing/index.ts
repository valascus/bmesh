/**
 * Test-only surface for `@bmesh/adapter-kit`. Re-exports the capability-gated
 * adapter-contract suite and the reusable Hono fixture server (both live in
 * `@bmesh/core/testing`, T0.5) so adapter authors can validate their adapter
 * against the bare `Adapter` contract and an in-process HTTP fixture without
 * reaching into `@bmesh/core` internals. Never imported by the runtime entry.
 */
export {
  adapterContract,
  contractColumns,
  contractRows,
  untoldGroupChange,
} from "@bmesh/core/testing";
export type { AdapterContractOptions, ContractData, ContractRow } from "@bmesh/core/testing";
export { groupContract, groupProblems } from "@bmesh/core/testing";
export type { GroupContract } from "@bmesh/core/testing";
export { createContractServer } from "@bmesh/core/testing";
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
} from "@bmesh/core/testing";
