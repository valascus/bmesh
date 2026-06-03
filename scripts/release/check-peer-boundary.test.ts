import { describe, expect, it } from "vitest";
import { checkPeerBoundary } from "./check-peer-boundary.ts";

describe("checkPeerBoundary", () => {
  it("reports no violations: neutral packages pull no vendor deps", () => {
    expect(checkPeerBoundary()).toEqual([]);
  });
});
