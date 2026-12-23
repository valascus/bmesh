/** Test-only: a grid with draft items over a server whose answers are released by hand. */
import {
  createGrid,
  defaultInMemoryCapabilities,
  deferredLive,
  evaluateFilter,
  InMemoryAdapter,
  keepOnTop,
  scopedSelection,
  viewState,
  type Adapter,
  type ColumnDef,
  type CreateGridOptions,
  type LivePatch,
  type PatchObserver,
  type Query,
} from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { flush } from "../cell/cell.harness";
import { createDraftStore, type DraftStore, type DraftStoreOptions } from "../draft-store";
import {
  createDraftSession,
  type CreateDraftSessionOptions,
  type CreateRequest,
  type CreateResult,
} from "./draft-session";

export interface Thing {
  readonly id: string;
  readonly side: string;
  readonly title: string | null;
  readonly amount: string | null;
  readonly due: string | null;
  readonly status: string | null;
  readonly urgent: boolean | null;
  readonly note: string | null;
}

export const thingColumns: readonly ColumnDef<Thing>[] = [
  { id: "id", field: "id", type: "string", header: "Reference", creatable: false },
  {
    id: "side",
    field: "side",
    type: "string",
    header: "Side",
    creatable: { fixedBy: "the grid" },
  },
  // The column has another name than its field.
  { id: "name", field: "title", type: "string", header: "Name", creatable: { required: true } },
  { id: "amount", field: "amount", type: "currency", currency: "GBP", header: "Amount" },
  { id: "due", field: "due", type: "string", header: "Due" },
  {
    id: "status",
    field: "status",
    type: "enum",
    values: ["open", "matched"],
    header: "Status",
  },
  { id: "urgent", field: "urgent", type: "boolean", header: "Urgent" },
  { id: "note", field: "note", type: "string", header: "Note" },
];
export const editors = { due: { kind: "date" as const }, name: { maxLength: 20 } };

export const makeThings = (count: number): Thing[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `t${i}`,
    side: "A",
    title: `Thing ${i}`,
    amount: `${i}.00`,
    due: null,
    status: "open",
    urgent: false,
    note: null,
  }));
export const emptyThing = (): Thing => ({
  id: "",
  side: "A",
  title: null,
  amount: null,
  due: null,
  status: null,
  urgent: null,
  note: null,
});

export interface PendingCreate {
  readonly request: CreateRequest<Thing>;
  /** The server stores the items that it does not refuse, and tells of them when it is live. */
  store(refuse?: Readonly<Record<string, string>>): CreateResult<Thing>;
  answer(result: CreateResult<Thing>): Promise<void>;
  fail(error: unknown): Promise<void>;
}

export interface ThingOptions extends Partial<
  Omit<CreateDraftSessionOptions<Thing>, "api" | "source" | "onCreate">
> {
  readonly rows?: number;
  readonly live?: boolean;
  readonly deferred?: boolean;
  /** The grid has no `keepOnTop` option. */
  readonly bare?: boolean;
  readonly locale?: string;
  readonly drafts?: DraftStoreOptions<Thing>;
  readonly source?: DraftStore<Thing>;
  readonly grid?: Partial<CreateGridOptions<Thing>>;
  readonly attach?: boolean;
  /** What the grid gets instead of the adapter: `channel.connect` of cell editing. */
  readonly connect?: (adapter: Adapter<Thing>) => Adapter<Thing>;
  readonly columns?: readonly ColumnDef<Thing>[];
}

export const mountDrafts = async (options: ThingOptions = {}) => {
  const {
    rows = 10,
    live = false,
    deferred = false,
    bare = false,
    locale = "en-GB",
    drafts = {},
    source = createDraftStore<Thing>({ empty: emptyThing, ...drafts }),
    grid = {},
    attach = true,
    connect = (adapter) => adapter,
    columns = thingColumns,
    ...rest
  } = options;
  const scheduler = createManualScheduler();
  const server = { rows: makeThings(rows), next: 1 };
  const observers = new Set<PatchObserver<Thing>>();
  const requests: Query<Thing>[] = [];
  const creates: PendingCreate[] = [];
  const said: string[] = [];
  const focused: string[] = [];
  const events: { ids: string[]; draftIds?: readonly string[]; isLate: boolean }[] = [];

  const memory = (): InMemoryAdapter<Thing> =>
    new InMemoryAdapter<Thing>({
      rows: [...server.rows],
      columns: thingColumns,
      getRowId: ({ id }) => id,
    });
  const makeAdapter = (): Adapter<Thing> => ({
    columns,
    capabilities: defaultInMemoryCapabilities(),
    getRows(query) {
      requests.push(query);
      return memory().getRows(query);
    },
    getGroupChildren: (request) => memory().getGroupChildren(request),
    countSelection: (request) => memory().countSelection(request),
    matches: (request) => memory().matches(request),
    ...(live
      ? {
          subscribe(observer: PatchObserver<Thing>) {
            observers.add(observer);
            return () => void observers.delete(observer);
          },
        }
      : {}),
  });
  const api = createGrid<Thing>({
    adapter: connect(makeAdapter()),
    getRowId: ({ id }) => id,
    scheduler,
    locale,
    selection: scopedSelection(),
    viewState: viewState(),
    ...(bare ? {} : { keepOnTop: keepOnTop() }),
    ...(deferred ? { live: deferredLive() } : {}),
    ...grid,
  });
  const emit = (patches: readonly LivePatch<Thing>[]): void => {
    for (const observer of observers) observer.onPatches?.(patches);
  };
  /** The rows of the server for the query of the grid. */
  const listed = (): Thing[] => {
    const { sort, filter } = api.getState();
    const [by] = sort ?? [];
    const out = server.rows.filter((row) =>
      evaluateFilter(filter, row, {
        columns: thingColumns,
        capabilities: defaultInMemoryCapabilities(),
        getRowId: ({ id }) => id,
      }),
    );
    if (!by) return out;
    const field = by.field as keyof Thing;
    const sign = by.direction === "desc" ? -1 : 1;
    return out.sort((a, b) => (String(a[field]) < String(b[field]) ? -sign : sign));
  };
  const makeSession = () => {
    const session = createDraftSession<Thing>({
      editors,
      ...rest,
      api,
      source,
      onCreate: (request) =>
        new Promise((resolve, reject) => {
          creates.push({
            request,
            store(refuse = {}) {
              const errors = Object.entries(refuse).map(([draftId, message]) => {
                const [field, words] = message.includes(":")
                  ? (message.split(":") as [string, string])
                  : [undefined, message];
                return { draftId, message: words, ...(field ? { field } : {}) };
              });
              const created = request.drafts
                .filter(({ id }) => !(id in refuse))
                .map(({ row }): Thing => {
                  const stored = { ...row, id: `new${(server.next += 1) - 1}` };
                  server.rows.push(stored);
                  const index = listed().indexOf(stored);
                  if (index >= 0)
                    emit([{ kind: "row-insert", rowId: stored.id, row: stored, index }]);
                  return stored;
                });
              return { created, errors };
            },
            async answer(result) {
              resolve(result);
              await flush();
            },
            async fail(error) {
              reject(error);
              await flush();
            },
          });
        }),
    });
    session.onEvent((event) => {
      if (event.kind === "announce") said.push(event.message);
      else if (event.kind === "focus-draft")
        focused.push(`${event.draftId}.${event.columnId ?? ""}`);
      else {
        const { rows: created, draftIds, isLate } = event;
        events.push({ ids: created.map(({ id }) => id), draftIds, isLate });
      }
    });
    return session;
  };
  const session = makeSession();
  if (attach) session.attach();
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 20; round += 1) {
      scheduler.tick();
      await flush();
      if (scheduler.pendingFrameCount() === 0) return;
    }
  };
  await settle();
  requests.length = 0;

  return {
    api,
    server,
    source,
    session,
    makeSession,
    makeAdapter,
    requests,
    creates,
    said,
    focused,
    events,
    emit,
    listed,
    settle,
    /** Adds a draft and types into it, by column. */
    add(values: Readonly<Record<string, string>> = {}): string {
      const added = session.addDraft();
      if (!added.ok) throw new Error(added.error.message);
      for (const [column, value] of Object.entries(values))
        session.setText(added.value, column, value);
      return added.value;
    },
    shown: (): (string | undefined)[] => api.getSnapshot().rows.map((row) => row.rowId),
    texts: (draftId: string): Record<string, string> =>
      Object.fromEntries(
        ["name", "amount", "due", "status", "urgent", "note"].map((column) => [
          column,
          session.getCell(draftId, column).text,
        ]),
      ),
  };
};
export type ThingHarness = Awaited<ReturnType<typeof mountDrafts>>;
