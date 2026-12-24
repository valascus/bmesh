/** Test-only: the real session over the form with late checks and a grid without a renderer. */
import { createGrid, editSeamsOf, type ColumnDef } from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { emptyLine, type LateForm, type Line } from "./late-form.harness";
import type { MountedRowMode } from "./row-mode.harness";
import { createRowSession, type RowSession } from "./row-session";
import { connectRows } from "./row-source";

const editable = (row: Line): boolean => !row.locked;
export const lineColumns: readonly ColumnDef<Line>[] = [
  { id: "name", field: "name", type: "string", header: "Name", editable },
  { id: "amount", field: "amount", type: "number", header: "Amount", editable },
  { id: "note", field: "note", type: "string", header: "Note", editable },
  { id: "rest", field: "rest", type: "number", header: "Rest" },
];

export const mountSession = (
  form: LateForm,
  locale = "en-GB",
): Omit<MountedRowMode, "session"> & { readonly session: RowSession<Line> } => {
  const rows = connectRows({ source: form, columns: lineColumns });
  const api = createGrid<Line>({
    adapter: rows.adapter,
    getRowId: rows.getRowId,
    scheduler: createManualScheduler(),
    locale,
  });
  const off = rows.adapter.subscribe!({ onPatches() {} });
  const session = createRowSession({
    api,
    rows,
    newRow: () => ({ ...emptyLine }),
    editors: { note: { maxLength: 12 } },
  });
  return {
    session,
    kept: () => editSeamsOf(api).getRetainedRowIds(),
    async shown() {
      const answer = await rows.adapter.getRows({
        range: { kind: "offset", offset: 0, limit: 100 },
      } as never);
      if (!answer.ok || answer.value.kind !== "flat") throw new Error("no rows");
      return new Map(answer.value.rows.map((row) => [rows.getRowId(row), row]));
    },
    end() {
      off();
      api.destroy();
    },
  };
};
