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
