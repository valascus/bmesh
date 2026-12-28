import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";
import { readManifest } from "./pack-packages.ts";
import {
  CLIENT_ENTRIES,
  doubledModules,
  entriesOf,
  OPTIONAL_PEER,
  runtimeCheck,
  undeclaredImports,
  vendorPeers,
} from "./smoke-install.ts";

const manifests = listPublishablePackages().map((pkg) => readManifest(pkg.dir));

describe("install smoke test", () => {
  it("covers the sub-entries and the style sheets", () => {
    const { modules, styles } = entriesOf(manifests);
    expect(modules).toEqual(
      expect.arrayContaining([
        "@bmesh/core",
        "@bmesh/core/internal",
        "@bmesh/core/testing",
        "@bmesh/editing/react",
      ]),
    );
    expect(styles).toEqual(
      expect.arrayContaining(["@bmesh/react/styles.css", "@bmesh/themes/dark.css"]),
    );
  });

  it("uses each entry of editing without react-hook-form, but the one that is for it", () => {
    const editing = manifests.filter(({ name }) => name === "@bmesh/editing");
    const { modules } = entriesOf(editing);
    expect([...modules].sort()).toEqual([...OPTIONAL_PEER.others, OPTIONAL_PEER.entry].sort());
  });

  it('checks "use client" at the top of the entries of client components, and of no other', () => {
    const { modules } = entriesOf(manifests);
    expect(modules).toEqual(expect.arrayContaining([...CLIENT_ENTRIES]));
    expect(CLIENT_ENTRIES).not.toContain("@bmesh/core");
    const check = runtimeCheck({ modules, styles: [] });
    expect(check).toContain(`${JSON.stringify(CLIENT_ENTRIES)}.includes(entry)`);
  });

  it("can install the lowest version of every peer", () => {
    for (const version of Object.values(vendorPeers(manifests, true))) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it("finds a module that is in two built files", () => {
    const dir = mkdtempSync(join(tmpdir(), "bmesh-doubled-"));
    try {
      const dist = join(dir, "dist");
      mkdirSync(join(dist, "internal"), { recursive: true });
      const write = (file: string, sources: readonly string[]): void =>
        writeFileSync(join(dist, file), JSON.stringify({ sources }));
      write("index.js.map", ["../src/index.ts", "../src/host.ts"]);
      write("internal/index.js.map", ["../../src/internal/index.ts"]);
      expect(doubledModules(dist)).toEqual([]);
      write("internal/index.js.map", ["../../src/internal/index.ts", "../../src/host.ts"]);
      expect(doubledModules(dist)).toEqual([resolve(dir, "src/host.ts")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds an import that the manifest does not name", () => {
    const manifest = { name: "@bmesh/a", version: "0.0.0", peerDependencies: { react: "^19.0.0" } };
    const code = `import { jsx } from "react/jsx-runtime";
import "./styles.js";
export { x } from "@bmesh/core/testing";
const y = import("exceljs");`;
    expect(undeclaredImports(manifest, [code])).toEqual(["@bmesh/core", "exceljs"]);
  });
});
