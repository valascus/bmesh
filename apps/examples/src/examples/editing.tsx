import { useEffect, useMemo, useState } from "react";
import {
  defaultInMemoryCapabilities,
  evaluateFilter,
  gridError,
  ok,
  type Adapter,
  type ColumnDef,
} from "@bmesh/core";
import { createEditChannel, type CellCommitRequest } from "@bmesh/editing";
import { CellEditing, useCellEditing, type EditorRenderContext } from "@bmesh/editing/react";
import { BMesh, useGridApi, type ReactColumnOverlay } from "@bmesh/react";
import "@bmesh/editing/styles.css";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * Cell editing against a server that takes its time and sometimes says no. Money is a decimal
 * string and a date is `yyyy-mm-dd` from the cell to the server.
 */

interface Payment {
  readonly id: string;
  readonly payee: string | null;
  readonly amount: string | null;
  readonly due: string | null;
  readonly status: string | null;
  readonly priority: number | null;
  readonly locked: boolean;
  /** Set by the server on every save. */
  readonly version: number;
}

const columns: readonly ColumnDef<Payment>[] = [
  { id: "id", field: "id", type: "string", header: "Reference", width: 120, pinned: "start" },
  { id: "payee", field: "payee", type: "string", header: "Payee", width: 220, editable: true },
  {
    id: "amount",
    field: "amount",
    type: "currency",
    currency: "GBP",
    header: "Amount",
    width: 140,
    editable: true,
  },
  { id: "due", field: "due", type: "string", header: "Due", width: 140, editable: true },
  {
    id: "status",
    field: "status",
    type: "enum",
    values: ["open", "approved", "paid"],
    header: "Status",
    width: 140,
    editable: true,
  },
  {
    id: "priority",
    field: "priority",
    type: "number",
    header: "Priority",
    width: 220,
    editable: true,
  },
  { id: "version", field: "version", type: "number", header: "Version", width: 100 },
];

type Editor = EditorRenderContext<Payment>;

/** A custom editor: buttons, with the keys 1 to 3. */
const PriorityEditor = ({
  start,
  onChange,
  control,
  fieldProps,
}: {
  start: unknown;
  onChange: Editor["setValue"];
  control: Editor["ref"];
  fieldProps: Editor["fieldProps"];
}) => {
  const [value, setValue] = useState(String(start ?? ""));
  const choose = (next: string): void => {
    setValue(next);
    onChange(next);
  };
  return (
    <div
      {...fieldProps}
      ref={control as React.Ref<HTMLDivElement>}
      role="radiogroup"
      tabIndex={-1}
      style={{ display: "flex", gap: 4, background: "var(--bmesh-color-surface, Canvas)" }}
      onKeyDown={(event) => {
        if (/^[123]$/.test(event.key)) choose(event.key);
      }}
    >
      {["1", "2", "3"].map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          tabIndex={-1}
          aria-checked={value === option}
          style={{ flex: 1, fontWeight: value === option ? 700 : 400 }}
          onClick={() => choose(option)}
        >
          {option}
        </button>
      ))}
    </div>
  );
};

const overlays: readonly ReactColumnOverlay<Payment>[] = [
  {
    id: "priority",
    renderEditor: ({ value, setValue, ref, fieldProps }) => (
      <PriorityEditor start={value} onChange={setValue} control={ref} fieldProps={fieldProps} />
    ),
  },
];

const statuses = ["open", "approved", "paid"];
const makePayments = (): Payment[] =>
  Array.from({ length: 500 }, (_, i) => ({
    id: `PAY-${String(i + 1).padStart(4, "0")}`,
    payee: `Supplier ${(i * 7) % 90}`,
    amount: `${(i * 137) % 5000}.${String((i * 31) % 100).padStart(2, "0")}`,
    due: `2027-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
    status: statuses[i % 3]!,
    priority: (i % 3) + 1,
    locked: i % 7 === 3,
    version: 1,
  }));

const compare = (a: unknown, b: unknown): number =>
  String(a ?? "").localeCompare(String(b ?? ""), "en", { numeric: true });

/** An HTTP server in miniature: no live updates, so the grid only knows what it asked for. */
const createServer = () => {
  let rows = makePayments();
  let settings = { delay: 1500, failNext: false, failSome: false };
  let handled = 0;
  const wait = (): Promise<void> => new Promise((done) => setTimeout(done, settings.delay));
  const adapter: Adapter<Payment> = {
    columns,
    capabilities: defaultInMemoryCapabilities(),
    getRows(query) {
      const [sort] = query.sort ?? [];
      const capabilities = adapter.capabilities;
      const found = rows.filter(
        (row) => !query.filter || evaluateFilter(query.filter, row, { columns, capabilities }),
      );
      if (sort) {
        const key = sort.field as keyof Payment;
        const sign = sort.direction === "desc" ? -1 : 1;
        found.sort((a, b) => sign * compare(a[key], b[key]));
      }
      const offset = query.range.kind === "offset" ? query.range.offset : 0;
      const page = found.slice(offset, offset + query.range.limit);
      return Promise.resolve(ok({ kind: "flat", rows: page, totalCount: found.length }));
    },
  };
  return {
    adapter,
    configure(next: Partial<typeof settings>): void {
      settings = { ...settings, ...next };
    },
    async save({ rowId, columnId, value }: CellCommitRequest<Payment>): Promise<Payment> {
      handled += 1;
      const fails = settings.failNext || (settings.failSome && handled % 3 === 0);
      settings.failNext = false;
      const before = rows.find(({ id }) => id === rowId)!;
      const row = { ...before, [columnId]: value, version: before.version + 1 } as Payment;
      if (!fails) rows = rows.map((other) => (other.id === rowId ? row : other));
      await wait();
      if (fails) throw gridError("validation", "The period is closed");
      return row;
    },
  };
};

export const EditingExample = () => {
  const [server] = useState(createServer);
  const [channel] = useState(() => createEditChannel<Payment>());
  const adapter = useMemo(() => channel.connect(server.adapter), [channel, server]);
  const interaction = useMemo(
    () => ({ isRowLocked: ({ locked }: Payment) => locked, rowName: ({ id }: Payment) => id }),
    [],
  );
  const api = useGridApi<Payment>({
    adapter,
    getRowId: ({ id }) => id,
    columns: overlays,
    locale: "en-GB",
    interaction,
  });
  const [afterEdit, setAfterEdit] = useState<"hold" | "move">("hold");
  const session = useCellEditing<Payment>({
    api,
    channel,
    afterEdit,
    onCellEdit: server.save,
    isRowLocked: interaction.isRowLocked,
    rowName: interaction.rowName,
    editors: {
      payee: { maxLength: 40, multiline: true, required: true },
      due: { kind: "date" },
    },
    editTriggers: ["type"],
  });

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const target = window as unknown as { gridApi?: unknown };
    target.gridApi = api;
    return () => void delete target.gridApi;
  }, [api]);

  return (
    <ExampleShell
      title="bmesh — cell editing"
      toolbarExtras={
        <>
          <label>
            Server answers after{" "}
            <select
              defaultValue="1500"
              onChange={(event) => server.configure({ delay: Number(event.currentTarget.value) })}
            >
              <option value="0">0 s</option>
              <option value="300">0.3 s</option>
              <option value="1500">1.5 s</option>
              <option value="5000">5 s</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              onChange={(event) => server.configure({ failSome: event.currentTarget.checked })}
            />{" "}
            Every third save fails
          </label>
          <button type="button" onClick={() => server.configure({ failNext: true })}>
            Fail the next save
          </button>
          <label>
            After an edit the row{" "}
            <select
              value={afterEdit}
              onChange={(event) => setAfterEdit(event.currentTarget.value as "hold" | "move")}
            >
              <option value="hold">stays</option>
              <option value="move">moves</option>
            </select>
          </label>
          <button type="button" onClick={() => api.refresh()}>
            Refresh
          </button>
        </>
      }
    >
      <GridFrame>
        <BMesh
          api={api}
          aria-label="Payments"
          overlay={<CellEditing<Payment> session={session} />}
        />
      </GridFrame>
    </ExampleShell>
  );
};
