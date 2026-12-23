/**
 * Internal options channel (master plan §7.6). Holds the `useGridApi` options that core has no
 * setter for yet, keyed by api (WeakMap: collected with the api), and enforces controlled-option
 * precedence: while a controlled option is supplied by the prop, the setter returns
 * `validation` / `controlled-option`.
 *
 * Missing core setters (the channel stands in until they land): `setDensity`/`setLook` (P2 stream
 * (d), core `view/density.ts`). `selectionPolicy`, `live` and `totals` have setters in core, which
 * `useGridApi` calls.
 * `interaction` is prop-only (no setter); stream (c) reads it from here.
 */
import type {
  AdapterResult,
  BlockCachePolicy,
  GridApi,
  RequestScheduler,
  SelectionPolicy,
} from "@bmesh/core";
import type {
  AnnouncementKind,
  Density,
  GridPart,
  InteractionOptions,
  LookOptions,
} from "../types/v2-contracts";

export interface GridOptionValues<TRow> {
  // Controlled by value.
  readonly density?: Density | undefined;
  readonly look?: Partial<LookOptions> | undefined;
  readonly selectionPolicy?: Partial<SelectionPolicy> | undefined;
  readonly interaction?: InteractionOptions<TRow> | undefined;
  // Latest-ref.
  readonly clock?: { readonly now: () => number; readonly timeZone: string } | undefined;
  readonly announcer?: false | ((message: string, kind: AnnouncementKind) => void) | undefined;
  readonly getTestId?: ((part: GridPart) => string | undefined) | undefined;
  readonly portalContainer?: HTMLElement | null | undefined;
  // Read once per gridKey.
  readonly requestScheduler?: RequestScheduler | undefined;
  readonly blockCache?: Partial<BlockCachePolicy> | undefined;
  readonly deferUntilSized?: boolean | undefined;
}

/** Options applied by value; `interaction` is controlled but prop-only (no setter). */
export const CONTROLLED_OPTIONS = ["density", "look", "selectionPolicy", "interaction"] as const;
export type ControlledOption = (typeof CONTROLLED_OPTIONS)[number];
/** Options a caller may set through the api (the stand-in for the missing core setters). */
export type SettableOption = Exclude<ControlledOption, "interaction">;

export const LATEST_REF_OPTIONS = ["clock", "announcer", "getTestId", "portalContainer"] as const;
export type LatestRefOption = (typeof LATEST_REF_OPTIONS)[number];

export const READ_ONCE_OPTIONS = ["requestScheduler", "blockCache", "deferUntilSized"] as const;

/** Parts whose test ids are resolved eagerly (rendered by the parts). */
const STATIC_TEST_ID_PARTS = [
  "root",
  "grid",
  "header",
  "body",
  "footer",
  "overlay",
  "status",
  "select-all",
] as const satisfies readonly GridPart[];

export interface GridOptionsChannel<TRow> {
  get<K extends keyof GridOptionValues<TRow>>(name: K): GridOptionValues<TRow>[K];
  isControlled(name: ControlledOption): boolean;
  /** Public setter path: `validation` / `controlled-option` while the prop controls it. */
  set<K extends SettableOption>(name: K, value: GridOptionValues<TRow>[K]): AdapterResult<void>;
  /**
   * Prop path (useGridApi, every commit): `undefined` releases control; an equal value (compared
   * structurally; function members of `interaction` are latest-ref) does nothing.
   */
  applyControlled<K extends ControlledOption>(name: K, value: GridOptionValues<TRow>[K]): void;
  /** Prop path for latest-ref options: stored without notifying, except a changed test id or portal. */
  setLatest(values: Pick<GridOptionValues<TRow>, LatestRefOption>): void;
  /** Resolved test id of a part (latest `getTestId`). */
  testId(part: GridPart): string | undefined;
  subscribe(listener: () => void): () => void;
  /** Changes, for tests and diagnostics: in-place applications of a controlled value. */
  readonly stats: { setterCalls: number };
}

/** Structural key; functions are dropped (latest-ref members never count as a change). */
export const structuralKey = (value: unknown): string => {
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value, (_key, v: unknown) => (typeof v === "function" ? undefined : v));
  } catch {
    return String(Math.random());
  }
};

const controlledOptionError = (name: string): AdapterResult<void> => ({
  ok: false,
  error: {
    kind: "validation",
    code: "controlled-option",
    message: `"${name}" is controlled by the useGridApi option; the prop is the only writer. Leave it undefined to drive it from the API.`,
  },
});

const createChannel = <TRow>(initial: GridOptionValues<TRow>): GridOptionsChannel<TRow> => {
  const values: Record<string, unknown> = { ...initial };
  const keys = new Map<string, string>();
  const controlled = new Set<string>();
  const listeners = new Set<() => void>();
  const stats = { setterCalls: 0 };
  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  const resolveTestIds = (): Map<string, string | undefined> => {
    const getTestId = values.getTestId as GridOptionValues<TRow>["getTestId"];
    return new Map(STATIC_TEST_ID_PARTS.map((part) => [part, getTestId?.(part)] as const));
  };
  let testIds = resolveTestIds();

  const channel: GridOptionsChannel<TRow> = {
    get: (name) => values[name] as never,
    isControlled: (name) => controlled.has(name),
    set(name, value) {
      if (controlled.has(name)) return controlledOptionError(name);
      const key = structuralKey(value);
      if (keys.get(name) === key) return { ok: true, value: undefined };
      keys.set(name, key);
      values[name] = value;
      stats.setterCalls += 1;
      notify();
      return { ok: true, value: undefined };
    },
    applyControlled(name, value) {
      if (value === undefined) {
        controlled.delete(name);
        return;
      }
      controlled.add(name);
      if (values[name] === value) return;
      // Latest-ref members (interaction callbacks) are always the newest.
      values[name] = value;
      const key = structuralKey(value);
      if (keys.get(name) !== key) {
        keys.set(name, key);
        stats.setterCalls += 1;
      }
      // Also for new callbacks alone: the checkboxes show what `isRowSelectable` and `rowName` say.
      notify();
    },
    setLatest(next) {
      const portalChanged = next.portalContainer !== values.portalContainer;
      for (const name of LATEST_REF_OPTIONS) values[name] = next[name];
      const resolved = resolveTestIds();
      let idsChanged = false;
      for (const [part, id] of resolved) if (testIds.get(part) !== id) idsChanged = true;
      testIds = resolved;
      if (portalChanged || idsChanged) notify();
    },
    testId(part) {
      if (testIds.has(part)) return testIds.get(part);
      const getTestId = values.getTestId as GridOptionValues<TRow>["getTestId"];
      return getTestId?.(part);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    stats,
  };
  for (const name of CONTROLLED_OPTIONS) channel.applyControlled(name, initial[name]);
  // What the grid is made with is no change.
  stats.setterCalls = 0;
  return channel;
};

const channels = new WeakMap<object, GridOptionsChannel<unknown>>();

/** Seeds the channel of a freshly constructed api (useGridApi construction only). */
export const initGridOptions = <TRow>(
  api: GridApi<TRow>,
  initial: GridOptionValues<TRow>,
): GridOptionsChannel<TRow> => {
  const channel = createChannel(initial);
  channels.set(api, channel as GridOptionsChannel<unknown>);
  return channel;
};

/** The options channel of an api (an api built without useGridApi gets an empty one). */
export const gridOptionsOf = <TRow>(api: GridApi<TRow>): GridOptionsChannel<TRow> => {
  let channel = channels.get(api) as GridOptionsChannel<TRow> | undefined;
  if (channel === undefined) {
    channel = createChannel<TRow>({});
    channels.set(api, channel as GridOptionsChannel<unknown>);
  }
  return channel;
};

/** The `clock` option as it is now, or the clock of the system. */
export const gridClockOf = (api: object | undefined): { now(): number } =>
  (api && channels.get(api)?.get("clock")) ?? Date;

/** `${grid}-row-${absoluteRowIndex}-checkbox` part name (R-APP-38, T-CP-08). */
export const rowCheckboxPart = (absoluteRowIndex: number): GridPart =>
  `row-${absoluteRowIndex}-checkbox`;

const viewportHosts = new WeakMap<object, number>();

/**
 * Records that a Body viewport (the element that measures the grid) is mounted for `api`; returns
 * the unmark. `useGridApi` defers `initial` only when such a host exists, so a headless api (no
 * `<BMesh>`, nothing to measure) is never held back waiting for a size (T-LC-08, E-5).
 */
export const markViewportHost = (api: object): (() => void) => {
  viewportHosts.set(api, (viewportHosts.get(api) ?? 0) + 1);
  return () => {
    const count = (viewportHosts.get(api) ?? 1) - 1;
    if (count <= 0) viewportHosts.delete(api);
    else viewportHosts.set(api, count);
  };
};

export const hasViewportHost = (api: object): boolean => viewportHosts.has(api);
