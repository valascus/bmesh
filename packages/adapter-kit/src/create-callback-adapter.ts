import { err, gridError, type Adapter } from "@bmesh/core";
import { resolveCapabilities, type CallbackCapabilitiesInput } from "./capabilities";

/**
 * What is not built here: the rest of `Adapter` is passed on as it is given. But for `local` and `over`,
 * which are the grid's own marks: an adapter that is spread into a config does not hand them on.
 */
type OptionalMember = Exclude<
  keyof Adapter<unknown>,
  "capabilities" | "columns" | "getRows" | "local" | "over"
>;

/** A `Record`, so that a member that `Adapter` gets is an error here until it is listed. */
const optionalMembers: Record<OptionalMember, true> = {
  sourceId: true,
  getGroupChildren: true,
  normaliseGroupKey: true,
  getChildren: true,
  childCount: true,
  subscribe: true,
  exportRows: true,
  getRowIds: true,
  countSelection: true,
  summariseSelection: true,
  matches: true,
};

type Context<TMethod> = TMethod extends (first: never, context?: infer TContext) => unknown
  ? NonNullable<TContext>
  : never;

/**
 * `columns`, `getRows`, and whichever of the optional members of `Adapter` the source has. A method is
 * on the adapter only when it is given: the grid asks whether it is there. Each one that is given is
 * used, also one that came with a spread of another adapter: a wrapper that filters in `getRows` has to
 * wrap `getGroupChildren`, `getRowIds`, `exportRows` and the selection methods too, or to leave them out.
 */
export interface CallbackAdapterConfig<TRow> extends Omit<
  Adapter<TRow>,
  "capabilities" | "getRows" | "exportRows" | "local" | "over"
> {
  capabilities?: CallbackCapabilitiesInput;
  getRows: (
    query: Parameters<Adapter<TRow>["getRows"]>[0],
    ctx: Context<Adapter<TRow>["getRows"]>,
  ) => ReturnType<Adapter<TRow>["getRows"]>;
  exportRows?: (
    request: Parameters<NonNullable<Adapter<TRow>["exportRows"]>>[0],
    ctx: Context<NonNullable<Adapter<TRow>["exportRows"]>>,
  ) => ReturnType<NonNullable<Adapter<TRow>["exportRows"]>>;
}

const aborted = (what: string) => err(gridError("aborted", `The ${what} was aborted.`));

/** Puts the optional members that `given` has on `adapter`, and no other. Not part of the package. */
export const addMembers = <TRow>(
  adapter: Adapter<TRow>,
  given: object,
  except?: OptionalMember,
): void => {
  for (const name of Object.keys(optionalMembers) as OptionalMember[]) {
    const member = (given as Partial<Record<OptionalMember, unknown>>)[name];
    if (member === undefined || name === except) continue;
    // Bound: `given` may be an object whose methods use `this`.
    Object.assign(adapter, {
      [name]: typeof member === "function" ? member.bind(given) : member,
    });
  }
  const { getGroupChildren, exportRows } = adapter;
  if (getGroupChildren) {
    adapter.getGroupChildren = async (request) => {
      if (request.signal?.aborted) return aborted("query");
      return getGroupChildren(request);
    };
  }
  if (exportRows) {
    adapter.exportRows = async (request, ctx = {}) => {
      if (ctx.signal?.aborted) return aborted("export");
      return exportRows(request, ctx);
    };
  }
};

/**
 * Build an {@link Adapter} from one callback per operation. Capabilities default
 * conservatively (read-only, offset, no count) and are deep-merged from the
 * supplied input. A pre-aborted signal short-circuits before `getRows`,
 * `getGroupChildren` and `exportRows` run. A member that is not given is not on the
 * result, so `exactOptionalPropertyTypes` never sees an explicit `undefined`.
 *
 * `source`: where the optional members are read, and what is their `this`; default the config. For an
 * adapter on top of this one, which builds `getRows` from a config of its own and passes that on.
 */
export const createCallbackAdapter = <TRow>(
  config: CallbackAdapterConfig<TRow>,
  source: Partial<
    Omit<CallbackAdapterConfig<TRow>, "columns" | "capabilities" | "getRows">
  > = config,
): Adapter<TRow> => {
  const adapter: Adapter<TRow> = {
    capabilities: resolveCapabilities(config.capabilities),
    columns: config.columns,
    getRows: async (query, ctx = {}) => {
      if (ctx.signal?.aborted) return aborted("query");
      return config.getRows(query, ctx);
    },
  };
  addMembers(adapter, source);
  return adapter;
};
