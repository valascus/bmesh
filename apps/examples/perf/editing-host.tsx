/**
 * Perf page for PF-TYPE and PF-PASTE (master plan §10.2): a grid with ten columns that can be edited,
 * once with cell editing and once with drafts above the list.
 * `perf/browser/editing.perf.spec.ts` drives `window.__perfEditing` and types with real keys.
 */
import { useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { InMemoryAdapter, keepOnTop, type ColumnDef } from "@bmesh/core";
import { createDraftStore, createEditChannel } from "@bmesh/editing";
import { CellEditing, DraftBand, useCellEditing, useDraftSession } from "@bmesh/editing/react";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/editing/styles.css";
import "@bmesh/react/styles.css";
import "@bmesh/themes/tokens.css";
import "@bmesh/themes/light.css";
import "./perf.css";
import { nextPaint } from "./driver";

const STATUSES = ["open", "approved", "paid"];
const TEXTS = ["payee", "reference", "description", "journal", "region", "owner"] as const;

type Item = {
  readonly id: string;
  readonly amount: string | null;
  readonly fee: number | null;
  readonly due: string | null;
  readonly status: string | null;
} & Readonly<Record<(typeof TEXTS)[number], string | null>>;

const text = (id: (typeof TEXTS)[number]): ColumnDef<Item> => ({
  id,
  field: id,
  type: "string",
  header: id,
  width: 140,
  editable: true,
});
/** The columns of the paste, in its order: money, a number, a date, a list and six of text. */
const EDITED: readonly ColumnDef<Item>[] = [
  text("payee"),
  {
    id: "amount",
    field: "amount",
    type: "currency",
    currency: "GBP",
    header: "amount",
    width: 120,
    editable: true,
  },
  { id: "fee", field: "fee", type: "number", header: "fee", width: 100, editable: true },
  { id: "due", field: "due", type: "string", header: "due", width: 120, editable: true },
  {
    id: "status",
    field: "status",
    type: "enum",
    values: STATUSES,
    header: "status",
    width: 120,
    editable: true,
  },
  ...TEXTS.slice(1).map(text),
];
const columns: readonly ColumnDef<Item>[] = [
  {
    id: "id",
    field: "id",
    type: "string",
    header: "id",
    width: 110,
    pinned: "start",
    creatable: false,
  },
  ...EDITED,
];

const items: readonly Item[] = Array.from({ length: 1_000 }, (_, i) => ({
  id: `R-${i}`,
  payee: `Payee ${i % 90}`,
  amount: `${(i * 137) % 5_000}.25`,
  fee: i % 40,
  due: "2027-04-03",
  status: STATUSES[i % 3]!,
  reference: `REF-${i}`,
  description: `Description of ${i}`,
  journal: `J${i % 40}`,
  region: "North",
  owner: "Team A",
}));

const PASTED = {
  payee: (i: number) => `Payee ${i}`,
  amount: (i: number) => (i % 3 === 0 ? `(${i},234.50)` : `${i}.5`),
  fee: (i: number) => `-${i}.25`,
  due: () => "03/04/2027",
  status: (i: number) => ["open", "APPROVED", "Paid"][i % 3]!,
  text: (i: number) => `Text of item ${i}`,
};
const pasted = (rows: number): string =>
  Array.from({ length: rows }, (_, i) =>
    EDITED.map(({ id }) => (PASTED[id as keyof typeof PASTED] ?? PASTED.text)(i)).join("\t"),
  ).join("\r\n");

const getRowId = ({ id }: Item): string => id;
const editors = { due: { kind: "date" } } as const;

const Cells = () => {
  const [channel] = useState(() => createEditChannel<Item>());
  const [adapter] = useState(() =>
    channel.connect(new InMemoryAdapter<Item>({ rows: items, columns, getRowId })),
  );
  const api = useGridApi<Item>({ adapter, getRowId, locale: "en-GB" });
  const session = useCellEditing<Item>({
    api,
    channel,
    editors,
    // Never called: the page types and does not save.
    onCellEdit: () => Promise.reject(new Error("not saved")),
  });
  return <BMesh api={api} aria-label="Items" overlay={<CellEditing<Item> session={session} />} />;
};

let addDraft: (() => unknown) | undefined;

const Drafts = () => {
  const [adapter] = useState(() => new InMemoryAdapter<Item>({ rows: items, columns, getRowId }));
  const [source] = useState(() => createDraftStore<Item>());
  const [top] = useState(() => keepOnTop());
  const api = useGridApi<Item>({ adapter, getRowId, locale: "en-GB", keepOnTop: top });
  const session = useDraftSession<Item>({
    api,
    source,
    editors,
    onCreate: () => Promise.reject(new Error("not created")),
  });
  addDraft = () => session.addDraft();
  const overlay = useMemo(() => <DraftBand<Item> session={session} />, [session]);
  return <BMesh api={api} aria-label="Items" overlay={overlay} />;
};

const waitFor = async (selector: string, count = 1): Promise<void> => {
  const start = performance.now();
  while (document.querySelectorAll(selector).length < count) {
    if (performance.now() - start > 20_000) throw new Error(`no ${count} of ${selector}`);
    await nextPaint();
  }
};

let root: Root | undefined;

const api = {
  async mount(kind: "cells" | "drafts"): Promise<void> {
    root?.unmount();
    const container = document.querySelector<HTMLElement>("#root")!;
    container.dataset.bmeshTheme = "light";
    root = createRoot(container);
    root.render(kind === "cells" ? <Cells /> : <Drafts />);
    await waitFor("[data-bmesh-row-id]");
    // Without a height the grid would draw all of its rows and drafts, and the numbers would be of that.
    const { height } = document.querySelector(".bmesh")!.getBoundingClientRect();
    if (height > innerHeight) throw new Error(`the grid is ${height} px high`);
    await nextPaint();
  },
  /** One more draft, with the keyboard in its first field. */
  async addDraft(): Promise<void> {
    const before = document.querySelectorAll("[data-bmesh-draft-id]").length;
    addDraft!();
    await waitFor("[data-bmesh-draft-id]", before + 1);
    document
      .querySelectorAll("[data-bmesh-draft-id]")
      [before]!.querySelector<HTMLElement>('[data-bmesh-draft-field="payee"]')!
      .focus();
    await nextPaint();
  },
  nextPaint,
  /** Pastes `rows` x 10 into the field with the keyboard: the time in the event, and up to the paint. */
  async paste(rows: number): Promise<{ handledMs: number; paintMs: number; drafts: number }> {
    const data = new DataTransfer();
    data.setData("text/plain", pasted(rows));
    const event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    });
    const start = performance.now();
    document.activeElement!.dispatchEvent(event);
    const handledMs = performance.now() - start;
    const paintMs = (await nextPaint()) - start;
    return {
      handledMs,
      paintMs,
      drafts: document.querySelectorAll("[data-bmesh-draft-id]").length,
    };
  },
};

export type PerfEditingApi = typeof api;
(window as unknown as { __perfEditing: PerfEditingApi }).__perfEditing = api;
