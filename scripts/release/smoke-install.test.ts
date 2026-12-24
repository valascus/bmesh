import { describe, expect, it } from "vitest";
import { listPublishablePackages } from "./list-publishable-packages.ts";
import { readManifest } from "./pack-packages.ts";
import { entriesOf, OPTIONAL_PEER, undeclaredImports, vendorPeers } from "./smoke-install.ts";

const manifests = listPublishablePackages().map((pkg) => readManifest(pkg.dir));

describe("install smoke test", () => {
  it("covers the sub-entries and the style sheets", () => {
    const { modules, styles } = entriesOf(manifests);
    expect(modules).toEqual(
      expect.arrayContaining(["@bmesh/core", "@bmesh/core/testing", "@bmesh/editing/react"]),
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

  it("can install the lowest version of every peer", () => {
    for (const version of Object.values(vendorPeers(manifests, true))) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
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
