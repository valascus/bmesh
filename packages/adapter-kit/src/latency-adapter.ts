import {
  err,
  gridError,
  type Adapter,
  type AdapterResult,
  type GetRowsResult,
  type Query,
} from "@bmesh/core";

export interface LatencyAdapterOptions {
  /** PRNG seed. The same seed and call order produce the same delays. Default 1. */
  seed?: number;
  /** Mean delay per call in ms. Default 120. */
  baseMs?: number;
  /** Half-width of the uniform jitter in ms: each delay is `baseMs ± jitterMs`. Default 40. */
  jitterMs?: number;
}

export type LatencyAdapter<TRow> = Adapter<TRow> & {
  /** Number of delayed calls that started (`getRows`, `getGroupChildren`, `getChildren`, `exportRows`, selection). */
  readonly calls: number;
  /** Calls whose delay was cut short by an abort. */
  readonly aborted: number;
  /** The delay (ms) chosen for each call, in call order. */
  readonly delays: readonly number[];
};

/** Mulberry32: a tiny seeded PRNG returning floats in [0, 1). */
const createRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/**
 * Wraps any adapter and delays each `getRows`, `getGroupChildren`, `exportRows` and selection call
 * (`getRowIds`, `countSelection`, `summariseSelection`, `matches`) by a seeded latency (`baseMs ± jitterMs`). A caller abort, before or during the delay, resolves with
 * `err({ kind: "aborted" })` and never reaches the wrapped adapter; the timer is cleared at once.
 * Used for perf fixtures and for tests that need realistic, reproducible server latency.
 */
export const createLatencyAdapter = <TRow>(
  inner: Adapter<TRow>,
  options: LatencyAdapterOptions = {},
): LatencyAdapter<TRow> => {
  const baseMs = options.baseMs ?? 120;
  const jitterMs = options.jitterMs ?? 40;
  const random = createRandom(options.seed ?? 1);
  const delays: number[] = [];
  let calls = 0;
  let aborted = 0;

  const nextDelay = (): number => {
    const delay = Math.max(0, baseMs + (random() * 2 - 1) * jitterMs);
    delays.push(delay);
    return delay;
  };

  /** Resolves `true` after the delay, `false` if the signal aborted first. */
  const wait = (signal: AbortSignal | undefined): Promise<boolean> => {
    if (signal?.aborted) {
      aborted += 1;
      return Promise.resolve(false);
    }
    calls += 1;
    const delay = nextDelay();
    return new Promise<boolean>((resolve) => {
      const onAbort = (): void => {
        clearTimeout(timer);
        aborted += 1;
        resolve(false);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve(true);
      }, delay);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  /** A selection member of `inner`, delayed; absent when `inner` lacks it (INV-23). */
  const delayed = <TReq extends { readonly signal: AbortSignal }, T>(
    call: ((req: TReq) => Promise<AdapterResult<T>>) | undefined,
  ) =>
    call &&
    (async (req: TReq): Promise<AdapterResult<T>> =>
      (await wait(req.signal))
        ? call.call(inner, req)
        : err(gridError("aborted", "The query was aborted.")));
  const getRowIds = delayed(inner.getRowIds);
  const countSelection = delayed(inner.countSelection);
  const summariseSelection = delayed(inner.summariseSelection);
  const matches = delayed(inner.matches);

  const adapter: LatencyAdapter<TRow> = {
    get capabilities() {
      return inner.capabilities;
    },
    get columns() {
      return inner.columns;
    },
    get calls() {
      return calls;
    },
    get aborted() {
      return aborted;
    },
    get delays() {
      return delays;
    },
    async getRows(
      query: Query<TRow>,
      ctx?: { signal?: AbortSignal },
    ): Promise<GetRowsResult<TRow>> {
      if (!(await wait(ctx?.signal))) {
        return err(gridError("aborted", "The query was aborted."));
      }
      return inner.getRows(query, ctx);
    },
    ...(inner.getChildren
      ? {
          async getChildren(parentId: string, ctx: { readonly signal: AbortSignal }) {
            if (!(await wait(ctx.signal))) {
              return err(gridError("aborted", "The query was aborted."));
            }
            return inner.getChildren!(parentId, ctx);
          },
        }
      : {}),
    ...(inner.childCount ? { childCount: (row: TRow) => inner.childCount!(row) } : {}),
    ...(inner.getGroupChildren
      ? {
          async getGroupChildren(req) {
            if (!(await wait(req.signal))) {
              return err(gridError("aborted", "The query was aborted."));
            }
            return inner.getGroupChildren!(req);
          },
        }
      : {}),
    ...(getRowIds ? { getRowIds } : {}),
    ...(countSelection ? { countSelection } : {}),
    ...(summariseSelection ? { summariseSelection } : {}),
    ...(matches ? { matches } : {}),
    ...(inner.sourceId !== undefined ? { sourceId: inner.sourceId } : {}),
    ...(inner.normaliseGroupKey ? { normaliseGroupKey: inner.normaliseGroupKey.bind(inner) } : {}),
    ...(inner.readGroupId ? { readGroupId: inner.readGroupId.bind(inner) } : {}),
    ...(inner.subscribe ? { subscribe: inner.subscribe.bind(inner) } : {}),
    ...(inner.exportRows
      ? {
          async exportRows(request, ctx) {
            if (!(await wait(ctx?.signal))) {
              return err(gridError("aborted", "The export was aborted."));
            }
            return inner.exportRows!(request, ctx);
          },
        }
      : {}),
  };
  return adapter;
};
