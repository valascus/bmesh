import { err, gridError, type Adapter } from "@bmesh/core";
import { resolveCapabilities, type CallbackCapabilitiesInput } from "./capabilities";

/** What is not built here: the rest of `Adapter` is passed on as it is given. */
type OptionalMember = Exclude<keyof Adapter<unknown>, "capabilities" | "columns" | "getRows">;

/** A `Record`, so that a member that `Adapter` gets is an error here until it is listed. */
const optionalMembers: Record<OptionalMember, true> = {
  local: true,
  sourceId: true,
  getGroupChildren: true,
  normaliseGroupKey: true,
  getChildren: true,
  childCount: true,
  subscribe: true,
  over: true,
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
 * on the adapter only when it is given: the grid asks whether it is there.
 */
export interface CallbackAdapterConfig<TRow> extends Omit<
  Adapter<TRow>,
  "capabilities" | "getRows" | "exportRows"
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
 */
export const createCallbackAdapter = <TRow>(config: CallbackAdapterConfig<TRow>): Adapter<TRow> => {
  const adapter: Adapter<TRow> = {
    capabilities: resolveCapabilities(config.capabilities),
    columns: config.columns,
    getRows: async (query, ctx = {}) => {
      if (ctx.signal?.aborted) return aborted("query");
      return config.getRows(query, ctx);
    },
  };
  addMembers(adapter, config);
  return adapter;
};
