// @vitest-environment node

import { describe, expect, it } from "vitest";

describe("environment safety (INV-13, E-13)", () => {
  it("T-LC-09 @bmesh/core and @bmesh/react import without window/document (node env)", async () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    const core = await import("@bmesh/core");
    const react = await import("./index");
    expect(typeof core.createGrid).toBe("function");
    expect(typeof react.useGridApi).toBe("function");
    // Transforming the source of both packages takes over 20 s alone on a slow disk; the assertion is
    // about module-scope safety, not import speed.
  }, 120_000);
});
