import { useEffect, useState, type Ref } from "react";
import { useForm, type FieldErrors, type Resolver } from "react-hook-form";
import { DecimalAccumulator, parseDecimal, type ColumnDef, type GridApi } from "@bmesh/core";
import {
  columnErrors,
  connectRows,
  csvToPaste,
  type CellEditorSpec,
  type RowSession,
} from "@bmesh/editing";
import { RowEditing, useRowEditing, type RowEditorContext } from "@bmesh/editing/react";
import { linesOf } from "@bmesh/editing/react-hook-form";
import { BMesh, useGridApi, type ReactColumnOverlay } from "@bmesh/react";
import "@bmesh/editing/styles.css";
import "./styles";
import { ExampleShell, GridFrame } from "./example-shell";

/**
 * A payment is split over accounts: the lines of a react-hook-form in a grid. The form has the values and the
 * rules, also one across the lines: together they have to be the total. `?rows=200` has more lines, and
 * `?editor=row` one editor over the whole line instead of a field in each cell.
 */

interface Line {
  /** Stays the same for as long as the line is there. */
  readonly key: string;
  readonly account: string | null;
  readonly tax: string | null;
  readonly text: string | null;
  readonly due: string | null;
  readonly amount: string | null;
  /** Calculated: what is left of the total after this line. */
  readonly rest: string;
  readonly posted: boolean;
}
interface PaymentForm {
  lines: Line[];
}

const TOTAL = "1000.00";
const accounts = ["Rent", "Travel", "Meals", "Software"];
const taxOf: Readonly<Record<string, string>> = { Rent: "0%", Meals: "10%" };

// Not in the component: the columns and editors stay the same objects.
const isOpen = ({ posted }: Line): boolean => !posted;
const columns: readonly ColumnDef<Line>[] = [
  {
    id: "account",
    field: "account",
    type: "enum",
    values: accounts,
    header: "Account",
    width: 160,
    editable: isOpen,
  },
  { id: "tax", field: "tax", type: "string", header: "Tax", width: 90, editable: isOpen },
  { id: "text", field: "text", type: "string", header: "Text", width: 220, editable: isOpen },
  { id: "due", field: "due", type: "string", header: "Due", width: 130, editable: isOpen },
  {
    id: "amount",
    field: "amount",
    type: "currency",
    currency: "GBP",
    header: "Amount",
    width: 140,
    editable: isOpen,
  },
  {
    id: "rest",
    field: "rest",
    type: "currency",
    currency: "GBP",
    header: "Left after it",
    width: 140,
  },
  { id: "actions", type: "actions", header: "Actions", width: 190, actions: [] },
];
const editors: Readonly<Record<string, CellEditorSpec<Line>>> = {
  account: { required: true },
  text: { maxLength: 40 },
  due: { kind: "date" },
  amount: { required: true },
};

// The rules of the form, as text and never as floats.
const negative = (amount: string): string =>
  amount.startsWith("-") ? amount.slice(1) : `-${amount}`;
const sum = (amounts: readonly (string | null)[]): string => {
  const total = new DecimalAccumulator();
  for (const amount of amounts) {
    const parts = parseDecimal(amount);
    if (parts.ok) total.add(parts.value);
  }
  return total.value();
};
const calculate = (lines: readonly Line[]): readonly Line[] => {
  let rest = TOTAL;
  return lines.map((line) => {
    if (parseDecimal(line.amount).ok) rest = sum([rest, negative(line.amount!)]);
    return line.rest === rest ? line : { ...line, rest };
  });
};
/** What the form fills in when the account changes; the user can change it. */
const fillIn = (field: string, value: unknown): Partial<Line> =>
  field === "account" ? { tax: taxOf[String(value)] ?? "20%" } : {};

const ofColumns = columnErrors({ columns, editors, locale: "en-GB" });
const resolver: Resolver<PaymentForm> = (values) => {
  const errors: FieldErrors<PaymentForm> = {};
  for (const [at, line] of values.lines.entries()) {
    const found = { ...ofColumns(line) };
    if (parseDecimal(line.amount).ok && line.amount!.startsWith("-")) {
      found.amount = "An amount cannot be negative";
    }
    for (const [field, message] of Object.entries(found)) {
      errors.lines ??= [];
      (errors.lines[at] ??= {})[field as keyof Line] = { type: "rule", message };
    }
  }
  const split = sum(values.lines.map(({ amount }) => amount));
  if (/[1-9]/.test(sum([TOTAL, negative(split)]))) {
    const message = `The lines are ${split} together, not ${TOTAL}`;
    Object.assign(errors, { root: { type: "total", message } });
  }
  return Object.keys(errors).length === 0 ? { values, errors: {} } : { values: {}, errors };
};

/** An editor of the whole line. It loads the accounts; the focus comes when its first field does. */
const LineEditor = ({ context }: { readonly context: RowEditorContext<Line> }) => {
  const { ref, row, groupProps, fieldProps, error, errorId, setValue, commit } = context;
  const [names, setNames] = useState<readonly string[]>();
  useEffect(() => {
    const timer = setTimeout(() => setNames(accounts), 300);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div {...groupProps} style={{ display: "flex", gap: 8, alignItems: "center" }}>
      {names === undefined ? (
        "Loading the accounts"
      ) : (
        <select
          {...fieldProps("account")}
          ref={ref as Ref<HTMLSelectElement>}
          value={row.account ?? ""}
          onChange={(event) => setValue("account", event.target.value || null)}
        >
          <option value="" />
          {names.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      )}
      <input
        {...fieldProps("amount")}
        value={row.amount ?? ""}
        onChange={(event) => setValue("amount", event.target.value || null)}
      />
      <button type="button" onClick={commit}>
        Done
      </button>
      <span id={errorId("account")}>{error("account")}</span>
      <span id={errorId("amount")}>{error("amount")}</span>
    </div>
  );
};

const params = new URLSearchParams(globalThis.location?.search);
const isWholeLine = params.get("editor") === "row";
const lineCount = Number(params.get("rows") ?? 0);
const emptyLine = { account: null, tax: null, text: null, due: null, amount: null, rest: "0" };
const newLine = (over: Partial<Line>): Line => ({
  key: crypto.randomUUID(),
  ...emptyLine,
  posted: false,
  ...over,
});
const firstLines = (): Line[] =>
  lineCount > 0
    ? Array.from({ length: lineCount }, (_, at) =>
        newLine({ key: `l${at}`, account: accounts[at % 4]!, text: `Line ${at}`, amount: "1.00" }),
      )
    : [
        newLine({ key: "l0", account: "Rent", tax: "0%", amount: "600.00", posted: true }),
        newLine({ key: "l1", account: "Travel", tax: "20%", amount: "150.00", due: "2027-03-28" }),
        newLine({ key: "l2", account: "Meals", tax: "10%", text: "Team lunch", amount: "250.00" }),
      ];

const actionsOf = (session: () => RowSession<Line>): ReactColumnOverlay<Line> => ({
  id: "actions",
  renderCell: ({ row }) => (
    <>
      <button type="button" onClick={() => session().duplicateRow(row.key)}>
        Duplicate
      </button>{" "}
      <button type="button" disabled={row.posted} onClick={() => session().removeRow(row.key)}>
        Remove
      </button>
    </>
  ),
});

export const RowModeExample = () => {
  const form = useForm<PaymentForm>({
    defaultValues: { lines: [...calculate(firstLines())] },
    resolver,
  });
  const [source] = useState(() => {
    const lines = linesOf(form, {
      name: "lines",
      key: "key",
      fields: ["account", "tax", "text", "due", "amount"],
      limits: { min: 1, max: 500 },
      calculate,
      fillIn,
    });
    return {
      ...lines,
      /** The copy of a posted line is not posted. */
      duplicate: (id: string) =>
        lines.insert(
          lines.getRowIds().indexOf(id) + 1,
          newLine({ ...lines.getRow(id), key: crypto.randomUUID(), posted: false }),
        ),
    };
  });
  const [rows] = useState(() => connectRows({ source, columns }));
  const api: GridApi<Line> = useGridApi({
    adapter: rows.adapter,
    getRowId: rows.getRowId,
    locale: "en-GB",
  });
  const session = useRowEditing({
    api,
    rows,
    editors,
    // The amount that is left is filled in.
    newRow: () => newLine({ amount: source.getRow(source.getRowIds().at(-1)!).rest }),
  });
  const [sent, setSent] = useState("");
  const [csv, setCsv] = useState("Travel,20%,Train,2027-04-01,12.50");

  useEffect(() => {
    api.setColumnOverlays([actionsOf(() => session)]);
    if (!import.meta.env.DEV) return;
    const target = window as unknown as { rowMode?: unknown };
    target.rowMode = { api, session, form, source };
    return () => void delete target.rowMode;
  }, [api, session, form, source]);

  return (
    <ExampleShell
      title="bmesh — the lines of a form"
      toolbarExtras={
        <>
          <button type="button" onClick={() => session.addRow()}>
            Add a line
          </button>
          <input aria-label="CSV" value={csv} onChange={(event) => setCsv(event.target.value)} />
          <button
            type="button"
            onClick={() => session.paste({}, csvToPaste(csv), { copied: true })}
          >
            Add from CSV
          </button>
        </>
      }
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setSent("");
          if (await session.validateAll()) {
            setSent(`Sent ${form.getValues("lines").length} lines`);
          }
        }}
      >
        <GridFrame style={{ height: "70vh" }}>
          <BMesh
            api={api}
            aria-label="Lines of the payment"
            overlay={
              isWholeLine ? (
                <RowEditing
                  session={session}
                  renderRowEditor={(context) => <LineEditor context={context} />}
                />
              ) : (
                <RowEditing session={session} />
              )
            }
          />
        </GridFrame>
        <button type="submit">Send £{TOTAL}</button> <output>{sent}</output>
      </form>
    </ExampleShell>
  );
};
