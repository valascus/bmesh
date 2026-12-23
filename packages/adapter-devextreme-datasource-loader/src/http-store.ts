import { composeSignals, releaseSignal } from "@bmesh/adapter-kit";
import type { DataSourceLoaderStore, LoadOptions, LoadResultObject } from "./load-options";

/**
 * Error thrown by a {@link DataSourceLoaderStore} when the backend returns a
 * non-OK HTTP status. Carries the status (and optional parsed body) so the
 * adapter can map it to the correct {@link import("@bmesh/core").GridError} kind
 * via the kit's `mapHttpError` instead of collapsing every failure to `network`.
 */
export class DataSourceLoaderHttpError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, statusText: string, body?: unknown) {
    super(
      `DataSourceLoader request failed with HTTP ${status}${statusText ? ` ${statusText}` : ""}.`,
    );
    this.name = "DataSourceLoaderHttpError";
    this.status = status;
    this.body = body;
  }
}

export interface HttpDataSourceLoaderStoreOptions {
  /** Endpoint that accepts a `LoadOptions` POST body and returns a `LoadResultObject`. */
  url: string;
  fetch?: typeof globalThis.fetch;
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  timeoutMs?: number;
}

/**
 * Default {@link DataSourceLoaderStore}: serialize `LoadOptions` to a JSON POST
 * body and `fetch` it, mapping the JSON response to a {@link LoadResultObject}.
 * This matches the `POST /load` endpoint of the `@bmesh/core/testing` fixture and
 * the server `GridRequest`/`GridResponse` contract. A non-OK status throws (the
 * adapter's `getRows` wrapper turns the rejection into a typed `GridError`).
 */
export const createHttpDataSourceLoaderStore = (
  options: HttpDataSourceLoaderStoreOptions,
): DataSourceLoaderStore => {
  const fetchImpl = options.fetch ?? globalThis.fetch;

  return {
    load: async (loadOptions: LoadOptions, ctx): Promise<LoadResultObject> => {
      const resolvedHeaders = options.headers ? await options.headers() : {};
      const signal = composeSignals([ctx?.signal], options.timeoutMs);
      const init: RequestInit = {
        method: "POST",
        headers: { ...resolvedHeaders, "content-type": "application/json" },
        body: JSON.stringify(loadOptions),
      };
      if (signal) init.signal = signal;

      try {
        const response = await fetchImpl(new Request(options.url, init));
        if (!response.ok) {
          let body: unknown;
          try {
            body = await response.json();
          } catch {
            body = undefined;
          }
          throw new DataSourceLoaderHttpError(response.status, response.statusText, body);
        }
        return (await response.json()) as LoadResultObject;
      } finally {
        releaseSignal(signal);
      }
    },
  };
};
