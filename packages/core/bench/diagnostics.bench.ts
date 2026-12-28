/**
 * T-BN-05 — diagnostics overhead per request (R-NFR-13: ≤ 0.1 ms). Run: `bun run bench`.
 *
 * One iteration = one tracked request (`beginRequest` + `endRequest`), the cost the grid adds to
 * every adapter call. Measured with no listener (the production default) and with one listener.
 */
import { describe } from "vitest";
import { bench } from "../../../scripts/bench";
import type { FetchReason } from "@bmesh/core";
import { createDiagnostics } from "@bmesh/core/internal";
import { trackedRequest } from "../src/diagnostics/diagnostics";

const reason: FetchReason = { kind: "window", direction: "down" };

const run = (diag: ReturnType<typeof createDiagnostics>, i: number): void => {
  const r = trackedRequest({
    reason,
    queryKey: "q",
    scope: "root",
    block: i % 500,
    priority: "visible",
    dedupeKey: `q|root|${i % 500}`,
  });
  diag.beginRequest(r);
  diag.endRequest(r, "ok");
};

describe("T-BN-05 diagnostics overhead per request", () => {
  const silent = createDiagnostics();
  let a = 0;
  bench("no listener", () => {
    run(silent, a++);
  });

  const observed = createDiagnostics();
  let sink = 0;
  observed.api.subscribe(() => {
    sink += 1;
  });
  let b = 0;
  bench("one listener", () => {
    run(observed, b++);
    if (sink < 0) throw new Error("unreachable");
  });
});
