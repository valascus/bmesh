import { createLatencyAdapter } from "@bmesh/adapter-kit";
import {
  err,
  gridError,
  InMemoryAdapter,
  ok,
  type Adapter,
  type AdapterResult,
  type FetchReason,
  type FilterExpr,
} from "@bmesh/core";
import type { CellCommitRequest, CreateRequest, CreateResult } from "@bmesh/editing";
import { schemaOf } from "./columns";
import { getItemId, linesOf, makeItems, PANES, type Item, type PaneKind } from "./data";

/** What the demo server does: answer, never answer, have no items, or fail. */
export type ServerMode = "data" | "loading" | "empty" | "error";

export interface ServerRequest {
  readonly pane: PaneKind | "page";
  /** `rows`, `groups` and `lines` are the lists; the rest are questions about them, and acts. */
  readonly call: string;
  readonly reason: string;
}

/** The items an act is for: ticked ids, or a filter that the server evaluates when it runs. */
export type ActTarget = { readonly ids: readonly string[] } | { readonly filter: FilterExpr<Item> };

const nameOf = (reason: FetchReason | undefined): string =>
  reason === undefined
    ? ""
    : reason.kind === "aux"
      ? `aux:${reason.op}`
      : reason.kind === "retry"
        ? "retry"
        : reason.kind;

export interface ItemsServerOptions {
  readonly latencyMs?: number;
  readonly mode?: ServerMode;
}

/**
 * One source of items behind three adapters, as a server has it: answers take time, money is text, and
 * everybody hears of a change. Every request is in `log`.
 */
export const createItemsServer = ({
  latencyMs = 120,
  mode: firstMode = "data",
}: ItemsServerOptions = {}) => {
  const first = makeItems();
  let items: readonly Item[] = [...first.bank, ...first.ledger];
  let mode = firstMode;
  /** Requests that wait while the server does not answer. */
  const waiting = new Set<() => void>();
  const log: ServerRequest[] = [];
  const rowsOf = (pane: PaneKind): readonly Item[] =>
    pane === "standard"
      ? items
      : items.filter(({ side }) => side === (pane === "bank" ? "Bank" : "Ledger"));
  const make = (pane: PaneKind, rows: readonly Item[]) =>
    new InMemoryAdapter<Item>({
      rows,
      columns: schemaOf(pane),
      getRowId: getItemId,
      // Files are read in blocks by the grid: this server does not make them.
      capabilities: { exportFormats: [] },
    });

  const open = (pane: PaneKind) => {
    const memory = make(pane, rowsOf(pane));
    const nothing = make(pane, []);
    const getChildren = async (parentId: string): Promise<AdapterResult<readonly Item[]>> => {
      const parent = items.find(({ id }) => id === parentId);
      return ok(parent && parent.childCount > 0 ? linesOf(parent) : []);
    };
    const { exportRows, calls, aborted, delays, ...remote } = createLatencyAdapter<Item>(
      Object.assign(memory, { getChildren }),
      { baseMs: latencyMs, jitterMs: 0 },
    );
    void [exportRows, calls, aborted, delays];

    /** Counts the request and answers it as the mode says. */
    const answer = async <T>(
      call: string,
      reason: string,
      signal: AbortSignal | undefined,
      run: () => Promise<AdapterResult<T>>,
    ): Promise<AdapterResult<T>> => {
      log.push({ pane, call, reason });
      while (mode === "loading" && !signal?.aborted) {
        await new Promise<void>((resolve) => {
          waiting.add(resolve);
          signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      }
      if (mode !== "error") return run();
      await new Promise((resolve) => setTimeout(resolve, latencyMs));
      return err(gridError("network", "The server did not answer."));
    };

    const adapter: Adapter<Item> = {
      ...remote,
      sourceId: `items:${pane}`,
      getRows: (query, ctx) =>
        answer("rows", nameOf(ctx?.reason), ctx?.signal, () =>
          mode === "empty" ? nothing.getRows(query, ctx) : remote.getRows(query, ctx),
        ),
      getGroupChildren: (req) =>
        answer("groups", nameOf(req.reason), req.signal, () => remote.getGroupChildren!(req)),
      getChildren: (id, ctx) => answer("lines", id, ctx.signal, () => remote.getChildren!(id, ctx)),
      getRowIds: (req) => answer("ids", "", req.signal, () => remote.getRowIds!(req)),
      countSelection: (req) => answer("count", "", req.signal, () => remote.countSelection!(req)),
      summariseSelection: (req) =>
        answer("summary", "", req.signal, () => remote.summariseSelection!(req)),
      matches: (req) => answer("matches", "", req.signal, () => remote.matches!(req)),
    };
    return { adapter, memory };
  };
  const sides = { standard: open("standard"), bank: open("bank"), ledger: open("ledger") };

  /** Every adapter tells its grid what is different. */
  const publish = (): void => {
    for (const pane of PANES) sides[pane].memory.setData(rowsOf(pane));
  };
  const createdBy = new Map<string, Item>();
  const isTwice = (a: Item, b: Item): boolean =>
    a.side === b.side && a.reference === b.reference && Number(a.amount) === Number(b.amount);

  /** Changes items; every adapter tells its grid. */
  const change = (ids: ReadonlySet<string>, next: (item: Item) => Item): number => {
    let count = 0;
    items = items.map((item) => {
      if (!ids.has(item.id)) return item;
      count += 1;
      return next(item);
    });
    publish();
    return count;
  };
  const delay = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, latencyMs * 2));
  const matched = (rule: string, by: string) => (item: Item) => ({
    ...item,
    status: "matched" as const,
    locked: true,
    matchingRule: rule,
    matchedBy: by,
  });

  return {
    adapters: {
      standard: sides.standard.adapter,
      bank: sides.bank.adapter,
      ledger: sides.ledger.adapter,
    } satisfies Record<PaneKind, Adapter<Item>>,
    log,
    getMode: (): ServerMode => mode,
    setMode(next: ServerMode): void {
      mode = next;
      for (const go of waiting) go();
      waiting.clear();
    },
    /** The items as the server has them now. */
    getItems: (): readonly Item[] => items,
    /** Matches, or takes that back. Resolves with the number of items. */
    async act(
      kind: "match" | "unmatch",
      target: ActTarget,
    ): Promise<AdapterResult<number>> {
      log.push({ pane: "page", call: kind, reason: "ids" in target ? "ids" : "filter" });
      await delay();
      if (mode === "error") return err(gridError("network", "The server did not answer."));
      let ids: ReadonlySet<string>;
      if ("ids" in target) ids = new Set(target.ids);
      else {
        // A list of its own: the adapters send their changes for the last query of their grid.
        const found = await make("standard", items).getRows({
          range: { kind: "offset", offset: 0, limit: items.length },
          filter: target.filter,
        });
        if (!found.ok) return found;
        ids = new Set(found.value.kind === "flat" ? found.value.rows.map(getItemId) : []);
      }
      return ok(
        change(
          ids,
          kind === "match"
            ? matched("Manual", "You")
            : (item) => ({
                ...item,
                status: "outstanding",
                locked: false,
                matchingRule: null,
                matchedBy: null,
              }),
        ),
      );
    },
    /** Saves one cell. Refuses an item that is locked by now, and rejects when the server is down. */
    async edit({ rowId, columnId, value }: CellCommitRequest<Item>): Promise<Item> {
      log.push({ pane: "page", call: "edit", reason: `${rowId}/${columnId}` });
      await delay();
      if (mode === "error") throw gridError("network", "The server did not answer.");
      const before = items.find(({ id }) => id === rowId);
      if (!before) throw gridError("not-found", "This item was removed.");
      if (before.locked) throw gridError("forbidden", "This item was matched meanwhile.");
      const own = value === null && columnId !== "amount" ? "" : value;
      change(new Set([rowId]), (item) => ({ ...item, [columnId]: own }));
      return items.find(({ id }) => id === rowId)!;
    },
    /** Creates items, each once: a draft that is sent again has the same key. */
    async create({ drafts }: CreateRequest<Item>): Promise<CreateResult<Item>> {
      log.push({ pane: "page", call: "create", reason: String(drafts.length) });
      await delay();
      if (mode === "error") throw gridError("network", "The server did not answer.");
      const errors: { draftId: string; field: string; message: string }[] = [];
      const created: Item[] = [];
      const added: Item[] = [];
      for (const { id: draftId, row, key } of drafts) {
        const reference = row.reference ?? "";
        const known = createdBy.get(key);
        if (!known && reference !== "" && items.some((item) => isTwice(item, row))) {
          errors.push({
            draftId,
            field: "reference",
            message: "There is an item like this already",
          });
          continue;
        }
        const item = known ?? {
          ...row,
          id: `${row.side.toLowerCase()}-new-${createdBy.size + 1}`,
          description: row.description ?? "",
          itemType: row.itemType ?? "",
          reference,
          createdOn: new Date().toISOString().slice(0, 10),
        };
        if (!known) added.push(item);
        createdBy.set(key, item);
        created.push(item);
      }
      items = [...items, ...added];
      publish();
      return { created, errors };
    },
    /** Somebody else deletes an item. */
    remove(id: string): void {
      items = items.filter((item) => item.id !== id);
      publish();
    },
    /** Splits an item into two lines. */
    async split(id: string): Promise<void> {
      log.push({ pane: "page", call: "split", reason: id });
      await delay();
      change(new Set([id]), (item) => ({ ...item, childCount: 2 }));
    },
    /** Somebody else's work: a few payments that are open on both sides are matched. */
    autoMatch(): number {
      const open = items.filter(({ status }) => status === "outstanding");
      const ledger = new Set(open.filter((i) => i.side === "Ledger").map((i) => i.reference));
      const newest = open
        .filter((i) => i.side === "Bank" && ledger.has(i.reference))
        .sort((a, b) => (a.transactionDate < b.transactionDate ? 1 : -1))
        .slice(0, 4);
      const references = new Set(newest.map((i) => i.reference));
      return change(
        new Set(items.filter((i) => references.has(i.reference)).map(getItemId)),
        matched("Reference and amount", "Auto match"),
      );
    },
  };
};

export type ItemsServer = ReturnType<typeof createItemsServer>;
