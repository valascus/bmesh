import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findViolations, GUARDED_FAMILIES, scan } from "./check-invariants.ts";

const check = (source: string) => findViolations("x.test.ts", source);

describe("check-invariants", () => {
  it("accepts plain invariant tests", () => {
    expect(check(`it("T-FD-01 columns identity -> 0 fetches", () => {});`)).toEqual([]);
    expect(
      check(`test('T-LC-06 heap', async () => {}); describe("T-KB-10 focus", () => {});`),
    ).toEqual([]);
  });

  it.each([
    `it.skip("T-FD-01 x", () => {});`,
    `it.todo("T-LC-02 x");`,
    `it.fails("T-BC-05 x", () => {});`,
    `test.fixme("T-CP-02 x", async () => {});`,
    `test.skip('T-PF-10 x', () => {});`,
    `describe.skip("T-KB-10 x", () => {});`,
    `xit("T-GT-04 x", () => {});`,
    `xtest("T-SL-01 x", () => {});`,
    "it.skip(`T-VZ-04 x`, () => {});",
    `it.skipIf(process.env.CI)("T-RN-01 x", () => {});`,
    `it.skipIf(isCI(env))("T-ED-06 x", () => {});`,
    `test.concurrent.skip("T-AU-04 x", () => {});`,
    `it.skip(\n  "T-CR-02 multi-line",\n  () => {},\n);`,
  ])("rejects %s", (source) => {
    expect(check(source)).toHaveLength(1);
  });

  it("ignores skipped tests that are not invariant IDs", () => {
    expect(check(`it.skip("some other test", () => {});`)).toEqual([]);
    expect(check(`it.todo("T-DOC-01 docs coverage");`)).toEqual([]);
    expect(check(`it.skip("not T-FD-01 at the start", () => {});`)).toEqual([]);
  });

  it("accepts .todo and .fixme only for allow-listed pending IDs", () => {
    const check = (source: string) => findViolations("x.test.ts", source, new Set(["T-LC-07"]));
    expect(check(`it.todo("T-LC-07 React Compiler build");`)).toEqual([]);
    expect(check(`test.fixme("T-LC-07 x", async () => {});`)).toEqual([]);
    expect(check(`it.skip("T-LC-07 x", () => {});`)).toHaveLength(1);
    expect(check(`it.todo.skip("T-LC-07 x");`)).toHaveLength(1);
    expect(check(`it.todo("T-FD-01 not pending");`)).toHaveLength(1);
  });

  it("guards every listed family", () => {
    expect(GUARDED_FAMILIES).toHaveLength(22);
    for (const family of GUARDED_FAMILIES) {
      expect(check(`it.skip("T-${family}-01 x", () => {});`)).toHaveLength(1);
    }
  });

  it("reports the line number", () => {
    const [violation] = check(`it("a", () => {});\n\nit.skip("T-FD-09 x", () => {});`);
    expect(violation?.line).toBe(3);
  });

  it("scans test files on disk and skips node_modules", () => {
    const dir = mkdtempSync(join(tmpdir(), "bmesh-invariants-"));
    try {
      mkdirSync(join(dir, "pkg"));
      mkdirSync(join(dir, "node_modules"));
      writeFileSync(join(dir, "pkg", "a.test.ts"), `it.skip("T-FD-01 x", () => {});\n`);
      writeFileSync(join(dir, "pkg", "b.test.ts"), `it("T-FD-02 x", () => {});\n`);
      writeFileSync(join(dir, "node_modules", "c.test.ts"), `it.skip("T-FD-03 x", () => {});\n`);
      const found = scan(dir);
      expect(found).toHaveLength(1);
      expect(found[0]?.file).toBe("pkg/a.test.ts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
