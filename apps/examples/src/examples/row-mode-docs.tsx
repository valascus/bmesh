import { useState } from "react";
import { useForm } from "react-hook-form";
import type { ColumnDef } from "@bmesh/core";
import { columnErrors, connectRows } from "@bmesh/editing";
import { RowEditing, useRowEditing } from "@bmesh/editing/react";
import { linesOf } from "@bmesh/editing/react-hook-form";
import { BMesh, useGridApi } from "@bmesh/react";
import "@bmesh/editing/styles.css";

interface Line {
  key: string;
  text: string | null;
  amount: string | null;
}

const columns: readonly ColumnDef<Line>[] = [
  { id: "text", field: "text", type: "string", header: "Text", editable: true },
  { id: "amount", field: "amount", type: "number", header: "Amount", editable: true },
];
const editors = { text: { maxLength: 40 }, amount: { required: true } };
const errorsOf = columnErrors({ columns, editors });

export const Lines = ({ first, send }: { first: Line[]; send(lines: Line[]): void }) => {
  const form = useForm<{ lines: Line[] }>({
    defaultValues: { lines: first },
    resolver: (values) => {
      const wrong = values.lines.map((line) =>
        Object.fromEntries(
          Object.entries(errorsOf(line)).map(([field, message]) => [field, { type: "x", message }]),
        ),
      );
      const isValid = wrong.every((errors) => Object.keys(errors).length === 0);
      return isValid ? { values, errors: {} } : { values: {}, errors: { lines: wrong } };
    },
  });
  const [source] = useState(() =>
    linesOf(form, { name: "lines", key: "key", fields: ["text", "amount"] }),
  );
  const [rows] = useState(() => connectRows({ source, columns }));
  const api = useGridApi({ adapter: rows.adapter, getRowId: rows.getRowId });
  const session = useRowEditing({
    api,
    rows,
    editors,
    newRow: () => ({ key: crypto.randomUUID(), text: null, amount: null }),
  });
  const submit = async () => {
    if (await session.validateAll()) send(form.getValues("lines"));
  };
  return (
    <>
      <BMesh api={api} aria-label="Lines" overlay={<RowEditing session={session} />} />
      <button onClick={() => session.addRow()}>Add a line</button>
      <button onClick={submit}>Send</button>
    </>
  );
};
