import { useEffect, useState } from "react";
import {
  decodeViewState,
  diffViewState,
  InMemoryAdapter,
  querySurface,
  viewState,
  type AppliedView,
  type ColumnDef,
  type FilterExpr,
  type ViewState,
} from "@bmesh/core";
import { createLatencyAdapter } from "@bmesh/adapter-kit";
import {
  BMesh,
  createLocalStorageViewStorage,
  useGridApi,
  useGridSelector,
  usePersistedViewState,
  useViewState,
  type ReactColumnOverlay,
} from "@bmesh/react";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Saved views. The grid reads, applies and compares a view; names, storing and the marker are the
 * app's. The view on screen is remembered by itself, so a reload opens where the user left.
 */
interface Invoice {
  id: string;
  supplier: string;
  status: "open" | "paid";
  amount: number;
  due: string;
}

const rows: readonly Invoice[] = Array.from({ length: 300 }, (_, i) => ({
  id: String(i),
  supplier: `${["Acme", "Bolt", "Core"][i % 3]} ${i}`,
  status: i % 4 === 0 ? "paid" : "open",
  amount: (i * 37) % 1000,
  due: `2026-${String((i % 12) + 1).padStart(2, "0")}-15`,
}));

const columns: readonly ColumnDef<Invoice>[] = [
  { id: "supplier", field: "supplier", header: "Supplier", type: "string" },
  { id: "status", field: "status", header: "Status", type: "enum", values: ["open", "paid"] },
  { id: "amount", field: "amount", header: "Amount", type: "number", width: 140 },
  { id: "due", field: "due", header: "Due", type: "date", width: 140 },
];
/** The dates are text here; the default format is for `Date` values. */
const overlays: readonly ReactColumnOverlay<Invoice>[] = [{ id: "due", formatValue: String }];
const getRowId = (row: Invoice): string => row.id;

const makeAdapter = (onRequest: () => void) => {
  const server = createLatencyAdapter(new InMemoryAdapter<Invoice>({ rows, columns, getRowId }), {
    baseMs: 60,
    jitterMs: 0,
  });
  const getRows = server.getRows.bind(server);
  server.getRows = (query, ctx) => {
    onRequest();
    return getRows(query, ctx);
  };
  return server;
};

const open: FilterExpr<Invoice> = {
  kind: "predicate",
  predicate: { field: "status", op: "eq", value: "open" },
};

/** A colleague saved this one when invoices still had an owner. */
const oldView = {
  version: 1,
  columns: { order: ["owner", "due", "supplier"], widths: { supplier: "auto" } },
  sort: [{ columnId: "due", direction: "asc" }],
  filters: { owner: { op: "eq", value: "Kim" } },
};

type Views = Readonly<Record<string, unknown>>;

/** The named views and the one in use, as this app stores them. */
interface Book {
  readonly views: Views;
  readonly current?: { readonly name: string; readonly applied: unknown } | undefined;
}
const BOOK = "bmesh-example-views";
const readBook = (): Book => {
  try {
    const book = JSON.parse(localStorage.getItem(BOOK) ?? "") as Book;
    return { ...book, views: { ...book.views } };
  } catch {
    return { views: { "Last year": oldView } };
  }
};
const writeBook = (book: Book): Book => {
  try {
    localStorage.setItem(BOOK, JSON.stringify(book));
  } catch {
    // Full or forbidden: the views last as long as the page.
  }
  return book;
};

const onScreen = createLocalStorageViewStorage("bmesh-example-view-on-screen");

const describeResult = ({ dropped }: AppliedView): string => {
  const parts = [...new Set(dropped.map(({ ref }) => ref))].join(", ");
  if (parts === "") return "View applied.";
  return dropped.some(({ widensResult }) => widensResult)
    ? `View applied without ${parts}, which no longer exists: you see more rows than it had.`
    : `View applied without ${parts}, which no longer exists.`;
};

export const SavedViewsExample = () => {
  const [requests, setRequests] = useState(0);
  const [adapter] = useState(() => makeAdapter(() => setRequests((count) => count + 1)));
  const [book, setBook] = useState(readBook);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const api = useGridApi<Invoice>({
    adapter,
    getRowId,
    columns: overlays,
    querySurface: querySurface(),
    viewState: viewState({ initial: onScreen.load }),
  });
  const { viewState: shownView, reset } = useViewState(api);
  const view = shownView!; // the grid has the `viewState` option
  usePersistedViewState(onScreen, view);
  useEffect(
    () => api.events.viewApplied.subscribe((applied) => setMessage(describeResult(applied))),
    [api],
  );
  const total = useGridSelector(api, (s) => s.totalCount);
  const onlyOpen = view.filterSlots?.["quick:open"] !== undefined;

  // The baseline is what the grid made of the saved view, not the saved view itself.
  const baseline = decodeViewState(book.current?.applied);
  const isDirty = diffViewState(
    baseline.ok ? baseline.value.state : api.getDefaultViewState()!,
    view,
  ).length;

  const use = (next: Views, chosen: string, applied: ViewState): void =>
    setBook(writeBook({ views: next, current: { name: chosen, applied } }));
  const apply = (chosen: string): void => {
    const result = chosen === "" ? reset() : api.applyViewState(book.views[chosen]);
    if (!result.ok) setMessage(result.error.message);
    else if (chosen === "") setBook(writeBook({ views: book.views }));
    else use(book.views, chosen, result.value.applied);
  };
  const save = (as: string): void => {
    use({ ...book.views, [as]: view }, as, view);
    setName("");
    setMessage(`Saved as ${as}.`);
  };
  const current = book.current?.name ?? "";

  return (
    <ExampleShell
      title="bmesh — saved views"
      toolbarExtras={
        <>
          <label>
            View{" "}
            <select value={current} onChange={(event) => apply(event.target.value)}>
              <option value="">Default</option>
              {Object.keys(book.views).map((key) => (
                <option key={key}>{key}</option>
              ))}
            </select>
          </label>
          <button type="button" disabled={!isDirty} onClick={() => apply(current)}>
            Undo changes
          </button>
          <button type="button" disabled={!isDirty || current === ""} onClick={() => save(current)}>
            Save
          </button>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim() !== "") save(name.trim());
            }}
          >
            <input
              aria-label="Name of the new view"
              placeholder="New view"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />{" "}
            <button type="submit">Save as</button>
          </form>
          <button
            type="button"
            aria-pressed={onlyOpen}
            onClick={() => api.setFilterSlot("quick:open", onlyOpen ? undefined : open)}
          >
            Open only
          </button>
          <button
            type="button"
            aria-pressed={view.columns.hidden.includes("due")}
            onClick={() => api.setColumnVisibility("due", view.columns.hidden.includes("due"))}
          >
            Hide due
          </button>
          <output aria-label="State of the view">{isDirty ? "Changed" : "Unchanged"}</output>
          <output aria-label="Status">
            {total ?? "–"} rows, {requests} requests
          </output>
          <span role="status">{message}</span>
        </>
      }
    >
      <GridFrame>
        <BMesh api={api} aria-label="Invoices" />
      </GridFrame>
    </ExampleShell>
  );
};
