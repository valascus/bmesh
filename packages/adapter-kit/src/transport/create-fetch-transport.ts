import { gridError, type GridError } from "@bmesh/core";
import type { GridTransport, GridTransportRequest, GridTransportResponse } from "./grid-transport";

export interface FetchTransportNormalizeContext {
  readonly callerAborted: boolean;
  readonly timedOut: boolean;
}

export interface CreateFetchTransportOptions {
  /** Performs one HTTP attempt. Resolves with a 2xx result; throws (or rejects) on failure. */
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
  };
  readonly normalizeError?: (cause: unknown, ctx: FetchTransportNormalizeContext) => GridError;
  /** Telemetry, called once per final failure. Never called for caller aborts. */
  readonly onFailure?: (e: GridError, req: GridTransportRequest) => void;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** ABP error envelope: `{ error: { code, message } }`. */
const readAbpError = (body: unknown): { code?: string; message?: string } | undefined => {
  if (!isRecord(body) || !isRecord(body["error"])) return undefined;
  const e = body["error"];
  const out: { code?: string; message?: string } = {};
  if (typeof e["code"] === "string" && e["code"] !== "") out.code = e["code"];
  if (typeof e["message"] === "string" && e["message"] !== "") out.message = e["message"];
  return out.code !== undefined || out.message !== undefined ? out : undefined;
};

const withMeta = (
  kind: GridError["kind"],
  message: string,
  cause: unknown,
  meta: { status?: number; code?: string; retryable: boolean },
): GridError => {
  const e = gridError(kind, message, cause);
  if (meta.status !== undefined) e.status = meta.status;
  if (meta.code !== undefined) e.code = meta.code;
  e.retryable = meta.retryable;
  return e;
};

/**
 * Map an HTTP status (and optional parsed body) to a {@link GridError} using the
 * Server/ABP conventions: 401 auth, 403 forbidden, 404 not-found, 422 with an ABP
 * error body validation (with `code`), other 4xx adapter, 5xx network (retryable).
 */
export const mapServerHttpError = (status: number, body?: unknown, cause?: unknown): GridError => {
  const c = cause ?? body;
  const abp = readAbpError(body);
  const base = `Request failed with HTTP ${status}.`;
  if (status === 401)
    return withMeta("auth", abp?.message ?? base, c, { status, retryable: false });
  if (status === 403) {
    return withMeta("forbidden", abp?.message ?? base, c, {
      status,
      ...(abp?.code !== undefined ? { code: abp.code } : {}),
      retryable: false,
    });
  }
  if (status === 404)
    return withMeta("not-found", abp?.message ?? base, c, { status, retryable: false });
  if (status === 422 && abp !== undefined) {
    return withMeta("validation", abp.message ?? base, c, {
      status,
      ...(abp.code !== undefined ? { code: abp.code } : {}),
      retryable: false,
    });
  }
  if (status >= 500 && status <= 599) {
    return withMeta("network", abp?.message ?? base, c, {
      status,
      ...(abp?.code !== undefined ? { code: abp.code } : {}),
      retryable: true,
    });
  }
  if (status >= 400 && status <= 499) {
    return withMeta("adapter", abp?.message ?? base, c, {
      status,
      ...(abp?.code !== undefined ? { code: abp.code } : {}),
      retryable: false,
    });
  }
  return withMeta("unknown", base, c, { status, retryable: false });
};

/**
 * Default cause normaliser. An HTTP failure is any thrown object carrying a numeric
 * `status` and optionally a parsed `body` (or `data`); anything else is a network failure.
 */
const defaultNormalizeError = (cause: unknown, ctx: FetchTransportNormalizeContext): GridError => {
  if (ctx.callerAborted) {
    return withMeta("aborted", "Request was aborted by the caller.", cause, { retryable: false });
  }
  if (ctx.timedOut) {
    return withMeta("timeout", "Request timed out.", cause, { retryable: true });
  }
  if (isRecord(cause) && typeof cause["status"] === "number") {
    return mapServerHttpError(cause["status"], cause["body"] ?? cause["data"], cause);
  }
  const msg = cause instanceof Error && cause.message ? cause.message : "Network request failed.";
  return withMeta("network", msg, cause, { retryable: true });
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
  withMeta("aborted", "Request was aborted by the caller.", cause, { retryable: false });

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
      try {
        return { ok: false, error: normalize(cause, ctx) };
      } catch {
        return { ok: false, error: defaultNormalizeError(cause, ctx) };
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
      let retry = false;
      try {
        retry = retries < maxRetries && shouldRetry(r.error, attempt);
      } catch {
        retry = false;
      }
      if (retry) {
        const proceed = await wait(base * 2 ** retries, req.signal);
        if (proceed) continue;
        return { ok: false, error: abortedError(req.signal.reason) };
      }
      try {
        opts.onFailure?.(r.error, req);
      } catch {
        // Telemetry must never break the transport.
      }
      return { ok: false, error: r.error };
    }
  };

  return { send };
};
