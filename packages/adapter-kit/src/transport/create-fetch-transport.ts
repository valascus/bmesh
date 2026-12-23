import type { GridError } from "@bmesh/core";
import { errorOf, isRecord, mapServerHttpError, shortText } from "../http-error";
import { mapRequestError } from "../request-error";
import type { GridTransport, GridTransportRequest, GridTransportResponse } from "./grid-transport";

export interface FetchTransportNormalizeContext {
  readonly callerAborted: boolean;
  readonly timedOut: boolean;
}

export interface CreateFetchTransportOptions {
  /**
   * Performs one HTTP attempt. Resolves with a 2xx result; throws (or rejects) on failure, with the `status`,
   * the parsed `body` and the `headers` of the response on what it throws. `fetch` itself does not throw for
   * a status.
   */
  readonly execute: (
    req: GridTransportRequest,
    signal: AbortSignal,
  ) => Promise<{ readonly status: number; readonly data: unknown }>;
  /** Used when `req.timeoutMs` is absent. No timeout when both are absent. finance: 60000. */
  readonly defaultTimeoutMs?: number;
  readonly retry?: {
    readonly maxRetries: number;
    /** Backoff before retry n (1-based) is `baseDelayMs * 2 ** (n - 1)`. */
    readonly baseDelayMs: number;
    /** `attempt` is the 1-based number of the attempt that just failed. Default: `e.retryable === true`. */
    readonly shouldRetry?: (e: GridError, attempt: number) => boolean;
    /**
     * The longest `Retry-After` of a server that is waited for, in ms. Default 60000. When it asks for more,
     * the request is not repeated, and the error says how long.
     */
    readonly maxRetryAfterMs?: number;
  };
  readonly normalizeError?: (cause: unknown, ctx: FetchTransportNormalizeContext) => GridError;
  /** Telemetry, called once per final failure. Never called for caller aborts. */
  readonly onFailure?: (e: GridError, req: GridTransportRequest) => void;
}

/**
 * Default cause normaliser. An HTTP failure is any thrown object carrying a numeric
 * `status` and optionally a parsed `body` (or `data`); anything else is a network failure.
 */
const defaultNormalizeError = (cause: unknown, ctx: FetchTransportNormalizeContext): GridError => {
  if (ctx.callerAborted) {
    return errorOf("aborted", "Request was aborted by the caller.", cause, { retryable: false });
  }
  if (ctx.timedOut) {
    return errorOf("timeout", "Request timed out.", cause, { retryable: true });
  }
  if (isRecord(cause) && typeof cause["status"] === "number") {
    return mapServerHttpError(cause["status"], cause["body"] ?? cause["data"], cause);
  }
  // An answer that is no JSON, such as a login page: another try brings the same.
  if (isRecord(cause) && cause["name"] === "SyntaxError") return mapRequestError(cause);
  const words = cause instanceof Error ? shortText(cause.message) : "";
  return errorOf("network", words || "Network request failed.", cause, { retryable: true });
};

/** The `Retry-After` of what was thrown, in ms: seconds or a date, from `Headers` or a plain object. */
const readRetryAfter = (cause: unknown): number | undefined => {
  const headers = isRecord(cause) ? cause["headers"] : undefined;
  if (!isRecord(headers)) return undefined;
  const value =
    typeof headers["get"] === "function"
      ? (headers as unknown as Headers).get("retry-after")
      : Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
  const text = String(value ?? "").trim();
  const ms = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - Date.now();
  return Number.isNaN(ms) ? undefined : Math.max(0, ms);
};

/** Resolves after `ms`, or early (false) when `signal` aborts. Always clears its timer. */
const wait = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });

const abortedError = (cause: unknown): GridError =>
  errorOf("aborted", "Request was aborted by the caller.", cause, { retryable: false });

/** HTTP execution seam (master plan §7.17): timeout, retry, error normalisation, telemetry. No queue. */
export const createFetchTransport = (opts: CreateFetchTransportOptions): GridTransport => {
  const normalize = opts.normalizeError ?? defaultNormalizeError;

  const attemptOnce = async (
    req: GridTransportRequest,
  ): Promise<{ ok: true; status: number; data: unknown } | { ok: false; error: GridError }> => {
    const timeoutMs = req.timeoutMs ?? opts.defaultTimeoutMs;
    const timeoutCtl = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (typeof timeoutMs === "number" && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        timeoutCtl.abort(new DOMException("The operation timed out.", "TimeoutError"));
      }, timeoutMs);
    }
    const signal = AbortSignal.any([req.signal, timeoutCtl.signal]);
    let onAbort: (() => void) | undefined;
    try {
      // Race so an `execute` that ignores its signal still settles on abort/timeout.
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
      const res = await Promise.race([opts.execute(req, signal), aborted]);
      return { ok: true, status: res.status, data: res.data };
    } catch (cause) {
      const callerAborted = req.signal.aborted;
      const ctx = { callerAborted, timedOut: !callerAborted && timedOut };
      const retryAfterMs = readRetryAfter(cause);
      const known = retryAfterMs === undefined ? {} : { retryAfterMs };
      try {
        return { ok: false, error: { ...normalize(cause, ctx), ...known } };
      } catch {
        return { ok: false, error: { ...defaultNormalizeError(cause, ctx), ...known } };
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  };

  const send = async <TBody = unknown>(
    req: GridTransportRequest,
  ): Promise<GridTransportResponse<TBody>> => {
    // A non-idempotent request (e.g. an export-job POST) is never retried: a retry could duplicate it.
    const maxRetries = req.idempotent === false ? 0 : Math.max(0, opts.retry?.maxRetries ?? 0);
    const base = opts.retry?.baseDelayMs ?? 0;
    const longest = opts.retry?.maxRetryAfterMs ?? 60_000;
    const shouldRetry = opts.retry?.shouldRetry ?? ((e: GridError) => e.retryable === true);
    let attempt = 0;
    for (;;) {
      attempt += 1;
      if (req.signal.aborted) return { ok: false, error: abortedError(req.signal.reason) };
      const r = await attemptOnce(req);
      if (r.ok) return { ok: true, status: r.status, data: r.data as TBody };
      // Caller abort wins over everything: no retry, no telemetry (INV-14).
      if (req.signal.aborted) {
        const error = r.error.kind === "aborted" ? r.error : abortedError(r.error.cause);
        return { ok: false, error };
      }
      const retries = attempt - 1;
      const { retryAfterMs = 0 } = r.error;
      let retry = false;
      try {
        retry = retries < maxRetries && shouldRetry(r.error, attempt);
      } catch {
        retry = false;
      }
      if (retry && retryAfterMs <= longest) {
        const proceed = await wait(Math.max(retryAfterMs, base * 2 ** retries), req.signal);
        if (proceed) continue;
        return { ok: false, error: abortedError(req.signal.reason) };
      }
      const error =
        retryAfterMs > longest
          ? {
              ...r.error,
              message: `${r.error.message} The server asks to wait ${Math.ceil(retryAfterMs / 1000)} seconds.`,
            }
          : r.error;
      try {
        opts.onFailure?.(error, req);
      } catch {
        // Telemetry must never break the transport.
      }
      return { ok: false, error };
    }
  };

  return { send };
};
