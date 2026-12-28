/** Names that were removed because they did nothing or had a full replacement. `bun run typecheck` checks them. */
import { describe, expectTypeOf, it } from "vitest";
import type * as core from "./index";
import type { AdapterCapabilities, CreateGridOptions, EditSeams, GridApi, Query } from "./index";

interface Row {
  id: string;
}

type Gone<T, Name> = Extract<keyof T, Name>;

describe("removed names", () => {
  it("are no options, methods, capabilities or keys of a query", () => {
    expectTypeOf<
      Gone<CreateGridOptions<Row>, "sortDebounceMs" | "gapPolicy" | "maxCachedRanges">
    >().toBeNever();
    expectTypeOf<Gone<GridApi<Row>, "refetch">>().toBeNever();
    expectTypeOf<
      Gone<
        AdapterCapabilities,
        "dottedPaths" | "liveUpdates" | "mutations" | "selectionSearchAndParams" | "projection"
      >
    >().toBeNever();
    expectTypeOf<Gone<AdapterCapabilities["aggregations"], "totalsDelivery">>().toBeNever();
    expectTypeOf<Gone<Query<Row>, "projection">>().toBeNever();
    expectTypeOf<Gone<core.CanonicalQueryKeyOptions, "projection">>().toBeNever();
    expectTypeOf<Gone<EditSeams<Row>, "attachDraftSource">>().toBeNever();
  });

  it("are no exports", () => {
    expectTypeOf<Gone<typeof core, "migrateGridState">>().toBeNever();
    // An export that is only a type has no key: the import is the check.
    // @ts-expect-error gone
    type GroupPathKey = core.GroupPathKey;
    // @ts-expect-error gone
    type V1 = core.GridStateV1<Row>;
    // @ts-expect-error gone
    type V2 = core.GridStateV2<Row>;
    // @ts-expect-error gone
    type Saved = core.WithSavedSelection<Row, object>;
    // @ts-expect-error gone
    type Selection = core.GridStateSelection<Row>;
    // @ts-expect-error gone
    type Legacy = core.LegacyGridStateSelection<Row>;
    // @ts-expect-error gone: `@bmesh/editing` has `DraftSource`
    type Source = core.DraftSource<Row>;
    // @ts-expect-error gone
    type Mutations = core.MutationCapabilities;
    expectTypeOf<
      [GroupPathKey, V1, V2, Saved, Selection, Legacy, Source, Mutations]
    >().not.toBeNever();
  });
});
