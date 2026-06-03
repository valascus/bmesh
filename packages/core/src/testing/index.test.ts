import { describe, expect, it } from "vitest";
import * as testingEntry from "./index";

describe("@hbfs-grid/core/testing entrypoint", () => {
  it("re-exports the capability-gated adapter-contract suite and fixtures", () => {
    expect(typeof testingEntry.adapterContract).toBe("function");
    expect(Array.isArray(testingEntry.contractRows)).toBe(true);
    expect(Array.isArray(testingEntry.contractColumns)).toBe(true);
  });

  it("re-exports the reusable Hono fixture server so apps/examples can mount it", () => {
    expect(typeof testingEntry.createContractServer).toBe("function");
    const server = testingEntry.createContractServer();
    expect(typeof server.app.request).toBe("function");
    expect(server.adapter).toBeDefined();
  });
});
