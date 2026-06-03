import { InMemoryAdapter } from "@hbfs-grid/core";
import { describe, expect, it } from "vitest";
import {
  adapterContract,
  contractColumns,
  contractRows,
  createContractServer,
  type ContractRow,
  type RestRowsResponse,
} from "./index";

describe("@hbfs-grid/adapter-kit/testing re-export", () => {
  it("re-exports a working Hono fixture server over contractRows (POST /rest/rows)", async () => {
    const server = createContractServer();
    const response = await server.app.request("/rest/rows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skip: 0, take: 10 }),
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as RestRowsResponse<ContractRow>;
    expect(json.rows).toHaveLength(3);
    expect(json.totalCount).toBe(3);
  });

  it("re-exports the DevExtreme /load wire shape", async () => {
    const server = createContractServer();
    const response = await server.app.request("/load", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        skip: 0,
        take: 10,
        group: [{ selector: "status" }],
        requireTotalCount: true,
        requireGroupCount: true,
      }),
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { totalCount: number; groupCount: number };
    expect(json.totalCount).toBe(3);
    expect(json.groupCount).toBe(2);
  });
});

// Smoke-prove the re-exported capability-gated suite registers against InMemory.
adapterContract(
  "adapter-kit re-export smoke",
  () =>
    new InMemoryAdapter<ContractRow>({
      rows: contractRows,
      columns: contractColumns,
      getRowId: (row) => row.id,
    }),
);
