import type { GridError } from "@bmesh/core";

/** One HTTP request through the transport seam (master plan §7.17, R-SRV-11). */
export interface GridTransportRequest {
  readonly url: string;
  readonly method: "POST" | "GET";
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  /** Maps to `GridError.kind: "timeout"`, never "aborted" (INV-14). */
  readonly timeoutMs?: number;
  /**
   * Whether the request is safe to repeat. `false` (e.g. an export-job POST, which would create a duplicate
   * job) means the transport never retries it, whatever the retry policy says. Default: retryable per policy.
   */
  readonly idempotent?: boolean;
}

export type GridTransportResponse<TBody = unknown> =
  | { readonly ok: true; readonly status: number; readonly data: TBody }
  | { readonly ok: false; readonly error: GridError };

/**
 * HTTP execution seam: headers, timeout, retry, error normalisation, telemetry.
 * Never throws. Retries happen only here. No queue — the RequestScheduler queues (D-8).
 */
export interface GridTransport {
  send<TBody = unknown>(req: GridTransportRequest): Promise<GridTransportResponse<TBody>>;
}
