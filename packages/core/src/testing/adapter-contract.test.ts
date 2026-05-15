import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { adapterContract, contractColumns, contractRows } from "./adapter-contract";

adapterContract(
  "InMemoryAdapter contract",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
    }),
  {
    createCursorAdapter: () =>
      new InMemoryAdapter({
        rows: contractRows,
        columns: contractColumns,
        getRowId: (row) => row.id,
        pagination: "cursor",
      }),
  },
);
