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

adapterContract(
  "InMemoryAdapter contract (filtering disabled)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { filtering: { enabled: false, operators: [] } },
    }),
);

adapterContract(
  "InMemoryAdapter contract (no grouping)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { grouping: { enabled: false } },
    }),
);

adapterContract(
  "InMemoryAdapter contract (sorting disabled)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { sorting: { enabled: false, multi: false } },
    }),
);

adapterContract(
  "InMemoryAdapter contract (approximate totalCount)",
  () =>
    new InMemoryAdapter({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
      capabilities: { totalCount: "approximate" },
    }),
);
