import { useEffect, useMemo, useState } from "react";
import {
  defaultInMemoryCapabilities,
  gridError,
  InMemoryAdapter,
  keepOnTop,
  querySurface,
  viewState,
  type Adapter,
  type ColumnDef,
  type LivePatch,
  type PatchObserver,
} from "@bmesh/core";
import {
  createDraftStore,
  type CreateRequest,
  type CreateResult,
  type CreateOutcome,
} from "@bmesh/editing";
import { DraftBand, useDraftSession } from "@bmesh/editing/react";
import { BMesh, cellCopy, useGridApi } from "@bmesh/react";
import "@bmesh/editing/styles.css";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * New items in rows above the list, typed or pasted from a sheet, and saved together by a server that can
 * be slow, refuse some, or never answer. It creates an item once per key.
 */

interface Entry {
  readonly id: string;
  readonly side: string;
  readonly payee: string | null;
  readonly amount: string | null;
  readonly due: string | null;
  readonly status: string | null;
  readonly note: string | null;
  readonly region: string | null;
}

const columns: readonly ColumnDef<Entry>[] = [
  {
    id: "id",
    field: "id",
    type: "string",
    header: "Reference",
    width: 130,
    pinned: "start",
    creatable: false,
  },
  {
    id: "payee",
    field: "payee",
    type: "string",
    header: "Payee",
    width: 200,
    creatable: { required: true },
  },
  {
    id: "amount",
    field: "amount",
    type: "currency",
    currency: "GBP",
    header: "Amount",
    width: 140,
  },
  { id: "due", field: "due", type: "string", header: "Due", width: 140 },
  {
    id: "status",
    field: "status",
    type: "enum",
    values: ["open", "approved", "paid"],
    header: "Status",
    width: 140,
  },
  { id: "note", field: "note", type: "string", header: "Note", width: 320 },
  {
    id: "side",
    field: "side",
    type: "string",
    header: "Side",
    width: 100,
    creatable: { fixedBy: "the grid" },
  },
  { id: "region", field: "region", type: "string", header: "Region", width: 160 },
];

const statuses = ["open", "approved", "paid"];
const makeEntries = (): Entry[] =>
  Array.from({ length: 1000 }, (_, i) => ({
    id: `INV-${String(i + 1).padStart(4, "0")}`,
    side: "Bank",
    payee: `Supplier ${(i * 7) % 90}`,
    amount: `${(i * 137) % 5000}.${String((i * 31) % 100).padStart(2, "0")}`,
    due: `2027-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
    status: statuses[i % 3]!,
    note: i % 5 === 0 ? "Checked" : null,
    region: ["North", "South", "East", "West"][i % 4]!,
  }));

const createServer = () => {
  let rows = makeEntries();
  let next = rows.length + 1;
  let settings = { delay: 300, refuses: false, answers: true };
  const byKey = new Map<string, Entry>();
  const observers = new Set<PatchObserver<Entry>>();
  const requests: string[] = [];
  const memory = (): InMemoryAdapter<Entry> =>
    new InMemoryAdapter<Entry>({ rows, columns, getRowId: ({ id }) => id });
  const adapter: Adapter<Entry> = {
    columns,
    capabilities: defaultInMemoryCapabilities(),
    getRows(query, options) {
      requests.push(options?.reason?.kind ?? "unknown");
      return memory().getRows(query);
    },
    getGroupChildren: (request) => memory().getGroupChildren(request),
    matches: (request) => memory().matches(request),
    subscribe(observer) {
      observers.add(observer);
      return () => void observers.delete(observer);
    },
  };
  const emit = (patches: readonly LivePatch<Entry>[]): void => {
    for (const observer of observers) observer.onPatches?.(patches);
  };
  return {
    adapter,
    requests,
    configure(change: Partial<typeof settings>): void {
      settings = { ...settings, ...change };
    },
    /** A colleague changes, or deletes, the item that was created last. */
    touch(kind: "change" | "delete"): void {
      const row = rows.at(-1)!;
      if (kind === "change") {
        const changed = { ...row, note: "Changed by a colleague" };
        rows = [...rows.slice(0, -1), changed];
        emit([{ kind: "row-update", rowId: row.id, row: changed, previousRow: row }]);
      } else {
        rows = rows.slice(0, -1);
        emit([{ kind: "row-delete", rowId: row.id, row, index: rows.length }]);
      }
    },
    async create({ drafts }: CreateRequest<Entry>): Promise<CreateResult<Entry>> {
      const { delay, refuses, answers } = settings;
      const created: Entry[] = [];
      const errors: { draftId: string; field?: string; message: string }[] = [];
      for (const [at, { id, row, key }] of drafts.entries()) {
        if (refuses && at % 2 === 1) {
          errors.push({ draftId: id, field: "amount", message: "Over the limit of this payee" });
          continue;
        }
        let stored = byKey.get(key);
        if (stored === undefined) {
          stored = { ...row, id: `INV-${String(next).padStart(4, "0")}` };
          next += 1;
          byKey.set(key, stored);
          rows = [...rows, stored];
        }
        created.push(stored);
      }
      await new Promise((done) => setTimeout(done, delay));
      if (!answers) await new Promise(() => {});
      if (created.length === 0 && errors.length === 0) throw gridError("validation", "No items");
      return { created, errors };
    },
  };
};

const describe = (outcome: CreateOutcome | undefined): string => {
  if (outcome === undefined) return "";
  switch (outcome.status) {
    case "created":
      return `Created ${outcome.createdIds.length}`;
    case "partial":
      return `Created ${outcome.createdIds.length}, ${outcome.failed} refused`;
    case "invalid":
      return `${outcome.invalidCount} to fix`;
    case "error":
      return outcome.error.message;
    default:
      return outcome.status;
  }
};

const empty = (): Entry => ({
  id: "",
  side: "Bank",
  payee: null,
  amount: null,
  due: null,
  status: null,
  note: null,
  region: null,
});

export const CreateItemsExample = () => {
  const [server] = useState(createServer);
  const [drafts] = useState(() => createDraftStore<Entry>({ empty }));
  const [options] = useState(() => ({
    keepOnTop: keepOnTop(),
    querySurface: querySurface<Entry>(),
    viewState: viewState(),
    copier: cellCopy(),
  }));
  const api = useGridApi<Entry>({
    adapter: server.adapter,
    getRowId: ({ id }) => id,
    locale: "en-GB",
    ...options,
  });
  const [outcome, setOutcome] = useState<CreateOutcome>();
  const session = useDraftSession<Entry>({
    api,
    source: drafts,
    onCreate: server.create,
    createTimeout: 3000,
    editors: { due: { kind: "date" }, payee: { maxLength: 40 } },
    confirmDiscard: (ids) => window.confirm(`Discard ${ids.length} new items?`),
  });
  const overlay = useMemo(() => <DraftBand<Entry> session={session} />, [session]);

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const target = window as unknown as Record<string, unknown>;
    Object.assign(target, { gridApi: api, draftSession: session, gridRequests: server.requests });
    return () => {
      for (const key of ["gridApi", "draftSession", "gridRequests"]) delete target[key];
    };
  }, [api, session, server]);

  return (
    <ExampleShell
      title="bmesh — create items"
      toolbarExtras={
        <>
          <button type="button" onClick={() => session.addDraft()}>
            New item
          </button>
          <button type="button" onClick={() => void session.create().then(setOutcome)}>
            Create
          </button>
          <button type="button" onClick={() => void session.discard()}>
            Discard
          </button>
          <output>{describe(outcome)}</output>
          <label>
            <input
              type="checkbox"
              onChange={(event) => server.configure({ refuses: event.currentTarget.checked })}
            />{" "}
            Refuse every second item
          </label>
          <label>
            <input
              type="checkbox"
              onChange={(event) => server.configure({ answers: !event.currentTarget.checked })}
            />{" "}
            Never answer
          </label>
          <button type="button" onClick={() => server.touch("change")}>
            Change the last item
          </button>
          <button type="button" onClick={() => server.touch("delete")}>
            Delete the last item
          </button>
          <button
            type="button"
            onClick={() => api.setSort([{ field: "amount", direction: "asc" }])}
          >
            Sort by amount
          </button>
          <button
            type="button"
            onClick={() =>
              api.setGroupBy(api.getState().groupBy?.length ? [] : [{ field: "region" }])
            }
          >
            Group by region
          </button>
          <button type="button" onClick={() => api.setColumnVisibility("payee", false)}>
            Hide Payee
          </button>
          <button type="button" onClick={() => api.setSearch("no such item")}>
            Search for nothing
          </button>
          <button type="button" onClick={() => api.refresh()}>
            Refresh
          </button>
        </>
      }
    >
      <GridFrame>
        <BMesh api={api} aria-label="Invoices" overlay={overlay} />
      </GridFrame>
    </ExampleShell>
  );
};
