import {
  adapterContract,
  contractColumns,
  createContractServer,
  type ContractRow,
} from "@bmesh/adapter-kit/testing";
import { type ColumnDef } from "@bmesh/core";
import { createDataSourceLoaderAdapter } from "./create-data-source-loader-adapter";
import { DataSourceLoaderHttpError } from "./http-store";
import type { DataSourceLoaderStore, LoadOptions, LoadResultObject } from "./load-options";

const server = createContractServer();

// A DataSourceLoaderStore that routes loadOptions through the in-process Hono
// fixture's `POST /load` endpoint, validating the adapter against the real wire
// shape (translate-query -> /load -> LoadResultObject -> map-result).
const fixtureStore: DataSourceLoaderStore = {
  load: async (options: LoadOptions): Promise<LoadResultObject> => {
    const response = await server.app.request("/load", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options),
    });
    if (!response.ok) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }
      throw new DataSourceLoaderHttpError(response.status, response.statusText, body);
    }
    return (await response.json()) as LoadResultObject;
  },
};

const create = (pagination: "offset" | "cursor" = "offset") =>
  createDataSourceLoaderAdapter<ContractRow>({
    store: fixtureStore,
    columns: contractColumns as ColumnDef<ContractRow>[],
    capabilities: {
      pagination,
      filtering: { enabled: true, operators: ["eq"] },
      sorting: { enabled: true, multi: true },
      grouping: { enabled: true },
      aggregations: { enabled: true, functions: ["sum"] },
      totalCount: "exact",
    },
  });

adapterContract("DataSourceLoaderAdapter contract (over Hono /load fixture)", () => create(), {
  createCursorAdapter: () => create("cursor"),
});
