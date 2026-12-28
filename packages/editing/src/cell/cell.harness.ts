/**
 * Test-only: a grid over a server whose every answer is released by hand. The server reads a row
 * request, and handles a save, when the test says so; the answer is sent later, in any order.
 */
import {
  createGrid,
  defaultInMemoryCapabilities,
  deferredLive,
  editSeamsOf,
  err,
  evaluateFilter,
  gridError,
  InMemoryAdapter,
  ok,
  scopedSelection,
  viewState,
  type Adapter,
  type AdapterResult,
  type ColumnDef,
  type CreateGridOptions,
  type GetRowsResult,
  type GridApi,
  type LivePatch,
  type PatchObserver,
  type Query,
} from "@bmesh/core";
import { createManualScheduler, type ManualScheduler } from "@bmesh/core/testing";
import type { CellCommitRequest, CreateEditSessionOptions, EditSession } from "./cell-session";
import type { EditChannel } from "./edit-channel";
import { openEntry } from "./entry.harness";

export interface Item {
  readonly id: string;
  readonly name: string | null;
  readonly amount: string | null;
  readonly due: string | null;
  readonly status: string | null;
  readonly locked: boolean;
}

export const itemColumns: readonly ColumnDef<Item>[] = [
  { id: "id", field: "id", type: "string", header: "Reference" },
  { id: "name", field: "name", type: "string", header: "Name", editable: true },
  {
    id: "amount",
    field: "amount",
    type: "currency",
    currency: "GBP",
    header: "Amount",
    editable: true,
  },
  { id: "due", field: "due", type: "string", header: "Due", editable: true },
  {
    id: "status",
    field: "status",
    type: "enum",
    values: ["open", "matched"],
    header: "Status",
    editable: true,
  },
];

export const makeItems = (count: number): Item[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `r${i}`,
    name: `Item ${i}`,
    amount: `${i + 1}.00`,
    due: "2026-12-01",
    status: "open",
    locked: false,
  }));

/** Lets promise chains run. Not a wait: nothing in the tests depends on time. */
export const flush = (): Promise<void> => new Promise((resolve) => void setImmediate(resolve));

export interface PendingSave {
  /** The grid that it was sent for, see `renew`. */
  readonly grid: number;
  readonly request: CellCommitRequest<Item>;
  /** The server writes the value; returns the row to answer with. */
  handle(): Item;
  answer(row?: Item): void;
  fail(error: unknown): void;
}

export interface PendingRead {
  readonly query: Query<Item>;
  /** The server has read the rows; the answer is still to come. */
  readonly isRead: boolean;
  /** Reads the rows now; `answer` sends them. */
  read(): void;
  answer(): void;
  fail(): void;
}

export interface CellHarness {
  readonly api: GridApi<Item>;
  readonly channel: EditChannel<Item>;
  readonly session: EditSession<Item>;
  readonly scheduler: ManualScheduler;
  readonly server: { rows: Item[]; stream: boolean };
  readonly saves: PendingSave[];
  readonly reads: PendingRead[];
  /** Row requests since the grid was mounted. */
  readonly requests: Query<Item>[];
  /** The query that the grid asked for last: a push of the server is about that one. */
  asked: Query<Item> | undefined;
  /** Requests of a grouped view: "top" for the list of groups, else the reason. */
  readonly grouped: string[];
  readonly said: string[];
  readonly focused: string[];
  /** Hold row requests until the test answers them. */
  holdReads: boolean;
  /** Row requests fail from now on. */
  failReads: boolean;
  /** Patches of the server wait here until `deliver`; null: they go at once. */
  delayed: (readonly LivePatch<Item>[])[] | null;
  /** The first of the delayed patches arrives. */
  deliver(): void;
  /** The rows of the query that the grid asked for last, as the server has them now. */
  listNow(): readonly Item[];
  /** The groups as the server has them now. */
  groupsNow(): Promise<GetRowsResult<Item>>;
  emit: (patches: readonly LivePatch<Item>[]) => void;
  /** Another adapter of the same server, as the app gives it to `api.setAdapter`. */
  nextAdapter(isOtherSource?: boolean): Adapter<Item>;
  /** How many grids there were before this one. */
  grid: number;
  /** A new grid in place of this one (`entry.harness.ts`), on the same adapter or on another one. */
  renew(isSameAdapter: boolean): void;
  /** Runs frames and promises until nothing is left to do. */
  settle(): Promise<void>;
  edit(rowId: string, columnId: string, draft: unknown): void;
  shown(rowId: string, columnId: string): string;
}

export interface HarnessOptions extends Partial<
  Omit<CreateEditSessionOptions<Item>, "api" | "mode" | "channel" | "onCellEdit">
> {
  readonly rows?: number;
  /** The adapter sends live patches. */
  readonly live?: boolean;
  readonly columns?: readonly ColumnDef<Item>[];
  readonly attach?: boolean;
  readonly frozen?: boolean;
  /** Live changes wait until `api.applyPending()`. */
  readonly deferred?: boolean;
  /** What the adapter can do, on top of what the memory adapter can. */
  readonly capabilities?: Partial<Adapter<Item>["capabilities"]>;
  /** More options of the grid, such as the size of its blocks. */
  readonly grid?: Partial<CreateGridOptions<Item>>;
  /** The grid reads and applies views. */
  readonly view?: boolean;
  /** The adapters have a `sourceId`: the same one, but for those of another source. */
  readonly isNamed?: boolean;
  /** The field that a column writes, when it is not the one with its name. */
  readonly sources?: Readonly<Record<string, keyof Item>>;
}

export const itemAdapter = (
  getRows: Adapter<Item>["getRows"],
  columns: readonly ColumnDef<Item>[] = itemColumns,
  subscribe?: (observer: PatchObserver<Item>) => () => void,
): Adapter<Item> => ({
  columns,
  capabilities: defaultInMemoryCapabilities(),
  getRows,
  ...(subscribe ? { subscribe } : {}),
});

export const mountCells = async (options: HarnessOptions = {}): Promise<CellHarness> => {
  const {
    rows = 20,
    live = false,
    columns,
    attach = true,
    frozen = false,
    deferred = false,
    view = false,
    isNamed = false,
    grid = {},
    capabilities = {},
    sources = {},
    ...rest
  } = options;
  const scheduler = createManualScheduler();
  const server = { rows: makeItems(rows), stream: live };
  const observers = new Set<PatchObserver<Item>>();
  const saves: PendingSave[] = [];
  const reads: PendingRead[] = [];
  const requests: Query<Item>[] = [];
  const grouped: string[] = [];
  const said: string[] = [];
  const focused: string[] = [];

  const select = (query: Query<Item>): readonly Item[] => {
    const [sort] = query.sort ?? [];
    const out = [...server.rows];
    const filtered = out.filter((row) =>
      evaluateFilter(query.filter, row, {
        columns: itemColumns,
        capabilities: defaultInMemoryCapabilities(),
        getRowId: ({ id }) => id,
      }),
    );
    out.splice(0, out.length, ...filtered);
    if (sort) {
      const key = sort.field as keyof Item;
      const sign = sort.direction === "desc" ? -1 : 1;
      out.sort(
        (a, b) => sign * String(a[key]).localeCompare(String(b[key]), "en", { numeric: true }),
      );
    }
    return out;
  };

  const harness: Pick<CellHarness, "asked" | "holdReads" | "failReads" | "delayed" | "grid"> = {
    grid: 0,
    asked: undefined,
    holdReads: false,
    failReads: false,
    delayed: null,
  };
  const failure = () => Promise.resolve(err(gridError("network", "The server is down.")));
  const getRows = (
    query: Query<Item>,
    isAux = false,
  ): Promise<AdapterResult<never> | GetRowsResult<Item>> => {
    requests.push(query);
    if (query.filter?.kind !== "id-in" && !isAux) harness.asked = query;
    if (harness.failReads) return failure();
    const { range } = query;
    const offset = range.kind === "offset" ? range.offset : 0;
    let result: GetRowsResult<Item> | undefined;
    const read = (): void => {
      const all = select(query);
      result = ok({
        kind: "flat",
        rows: all.slice(offset, offset + range.limit),
        totalCount: all.length,
      });
    };
    if (!harness.holdReads) {
      read();
      return Promise.resolve(result!);
    }
    return new Promise((resolve) => {
      const pending = {
        query,
        get isRead() {
          return result !== undefined;
        },
        read,
        answer() {
          if (result === undefined) read();
          pending.end(result!);
        },
        fail: () => void failure().then(pending.end),
        end(answer: AdapterResult<never> | GetRowsResult<Item>) {
          resolve(answer);
          const at = reads.indexOf(pending);
          if (at >= 0) reads.splice(at, 1);
        },
      };
      reads.push(pending);
    });
  };
  /** Groups come from the memory adapter, over the rows the server has at that moment. */
  const memory = (): InMemoryAdapter<Item> =>
    new InMemoryAdapter<Item>({
      rows: [...server.rows],
      columns: itemColumns,
      getRowId: ({ id }) => id,
    });
  let lastGroups: Query<Item> | undefined;
  const topGroups = (query: Query<Item>): Promise<GetRowsResult<Item>> => {
    grouped.push("top");
    harness.asked = query;
    lastGroups = query;
    return harness.failReads ? failure() : memory().getRows(query);
  };
  let source = 0;
  const makeAdapter = (): Adapter<Item> => ({
    ...(isNamed ? { sourceId: `source ${source}` } : {}),
    ...itemAdapter(
      (query, ctx) =>
        query.groupBy?.length
          ? topGroups(query)
          : (getRows(query, ctx?.reason?.kind === "aux") as Promise<GetRowsResult<Item>>),
      columns,
      live
        ? (observer) => {
            observers.add(observer);
            return () => void observers.delete(observer);
          }
        : undefined,
    ),
    capabilities: { ...defaultInMemoryCapabilities(), ...capabilities },
    getGroupChildren: (request) => {
      grouped.push(String(request.reason?.kind));
      return harness.failReads ? failure() : memory().getGroupChildren(request);
    },
    countSelection: (request) => memory().countSelection(request),
    matches: (request) => memory().matches(request),
  });
  let adapter = frozen ? Object.freeze(makeAdapter()) : makeAdapter();
  const { api, channel, ...entry } = openEntry<Item>(adapter, (own, enabled) =>
    createGrid<Item>({
      adapter: own,
      enabled,
      getRowId: ({ id }) => id,
      scheduler,
      locale: "en-GB",
      selection: scopedSelection(),
      ...(deferred ? { live: deferredLive() } : {}),
      ...(view ? { viewState: viewState() } : {}),
      ...grid,
    }),
  );
  const emit = (patches: readonly LivePatch<Item>[]): void => {
    if (harness.delayed !== null) harness.delayed.push(patches);
    else send(patches);
  };
  const send = (patches: readonly LivePatch<Item>[]): void => {
    for (const observer of observers) observer.onPatches?.(patches);
  };
  /** The options of one render: those of the next grid know that they are. */
  const optionsOf = (grid: number): Parameters<typeof entry.session>[0] => ({
    ...rest,
    onCellEdit: (request) =>
      new Promise((resolve, reject) => {
        const pending: PendingSave = {
          grid,
          request,
          handle() {
            const at = server.rows.findIndex(({ id }) => id === request.rowId);
            const field = sources[request.columnId] ?? (request.columnId as keyof Item);
            const before = server.rows[at]!;
            const row = { ...before, [field]: request.value } as Item;
            server.rows[at] = row;
            if (server.stream) {
              emit([
                {
                  kind: "cell-update",
                  rowId: row.id,
                  field: field as "name",
                  value: request.value,
                  previousValue: before[field],
                },
              ]);
            }
            return row;
          },
          answer(row) {
            drop();
            resolve(row);
          },
          fail(error) {
            drop();
            reject(error);
          },
        };
        const drop = (): void => {
          const at = saves.indexOf(pending);
          if (at >= 0) saves.splice(at, 1);
        };
        saves.push(pending);
      }),
  });
  const session = entry.session(optionsOf(0));
  session.onEvent((event) => {
    if (event.kind === "announce") said.push(event.message);
    else focused.push(`${event.rowId}.${event.columnId}`);
  });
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

  const mounted: CellHarness = Object.assign(harness, {
    api,
    channel,
    session,
    scheduler,
    server,
    saves,
    reads,
    requests,
    grouped,
    said,
    focused,
    emit,
    listNow: () => select(harness.asked ?? { range: { kind: "offset", offset: 0, limit: 1 } }),
    deliver: () => send(harness.delayed?.shift() ?? []),
    groupsNow: () => memory().getRows(lastGroups!),
    nextAdapter: (isOtherSource = false) => {
      if (isOtherSource) source += 1;
      adapter = makeAdapter();
      return entry.connect(adapter);
    },
    renew(isSameAdapter: boolean) {
      if (!isSameAdapter) {
        source += 1;
        adapter = makeAdapter();
      }
      const next = entry.renew(adapter);
      harness.grid += 1;
      entry.session(optionsOf(harness.grid)); // the effect of the hook runs after those of the old grid
      Object.assign(harness, next);
    },
    settle,
    edit(rowId: string, columnId: string, draft: unknown) {
      // As a user does it: `beginEdit` is for the app, and does not commit the editor that is open.
      const seams = editSeamsOf(mounted.api);
      if (!seams.activate(rowId, columnId, "dblclick")) {
        throw new Error(`cannot edit ${rowId}.${columnId}: ${seams.rejectReason(rowId, columnId)}`);
      }
      // Typed, as in the built-in editors; a value that is not text comes from a custom editor.
      if (typeof draft === "string") session.setText(draft);
      else session.setDraft(draft);
    },
    /** What the screen says: the unsaved value of a cell, else the grid's. */
    shown(rowId: string, columnId: string) {
      const mark = session
        .getView()
        .marks.find((cell) => cell.rowId === rowId && cell.columnId === columnId);
      return mark ? mark.text : String(mounted.api.getCellValue(rowId, columnId) ?? "");
    },
  });
  return mounted;
};
