/// <reference types="node" />

import { readFileSync, readdirSync } from "node:fs";
import postcss, { type AtRule, type Node, type Root, type Rule } from "postcss";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const themeFiles = readdirSync(new URL(".", import.meta.url)).filter((file) =>
  file.endsWith(".css"),
);
const themes = new Map<string, Root>(themeFiles.map((file) => [file, postcss.parse(read(file))]));
/** The structural styles of other packages that read theme tokens. */
const structural = ["../../react/src/styles.css", "../../editing/src/styles.css"].map((file) =>
  postcss.parse(read(file)),
);
const docs = read("../../../apps/docs/src/content/docs/theming.md");

const tokensIn = (text: string): string[] => text.match(/--bmesh-[a-z0-9-]*[a-z0-9]/g) ?? [];

const declared = (root: Root): Set<string> => {
  const found = new Set<string>();
  root.walkDecls(/^--bmesh-/, (decl) => {
    found.add(decl.prop);
  });
  return found;
};

/** Each `var()` that reads a token, and whether it has a fallback of its own. */
const reads = (roots: readonly Root[]): Map<string, boolean> => {
  const found = new Map<string, boolean>();
  for (const root of roots) {
    root.walkDecls((decl) => {
      for (const [, token, after] of decl.value.matchAll(
        /var\(\s*(--bmesh-[a-z0-9-]+)\s*([,)])/g,
      )) {
        const hasFallback = after === ",";
        found.set(token!, (found.get(token!) ?? true) && hasFallback);
      }
    });
  }
  return found;
};

/** The tables of the docs page: one token per row, in the first cell. */
const tableTokens = (section: string): Set<string> =>
  new Set([...section.matchAll(/^\| `(--bmesh-[a-z0-9-]+)`/gm)].map(([, token]) => token!));
const documented = tableTokens(docs);
const writtenByGrid = tableTokens(docs.split("## Values that the grid writes")[1] ?? "");

/** Declared by the themes and read by no rule of bmesh: names that stay (ADR-0010), for an app's own rules. */
const keptNames = new Set([
  "--bmesh-draft-band-bg",
  "--bmesh-editing-error-color",
  "--bmesh-editing-pending-color",
]);

const allThemeDeclared = new Set([...themes.values()].flatMap((root) => [...declared(root)]));
const themeReads = reads([...themes.values()]);
const allReads = reads([...themes.values(), ...structural]);

describe("@bmesh/themes tokens", () => {
  it("documents every token that a theme declares", () => {
    expect([...allThemeDeclared].filter((token) => !documented.has(token))).toEqual([]);
  });

  it("documents every token that a style reads", () => {
    expect([...allReads.keys()].filter((token) => !documented.has(token))).toEqual([]);
  });

  it("documents no token that nothing declares, reads or writes", () => {
    const known = new Set([...allThemeDeclared, ...allReads.keys(), ...writtenByGrid]);
    expect([...documented].filter((token) => !known.has(token))).toEqual([]);
  });

  it("reads every token that it declares, but for the names that are kept", () => {
    const unread = [...allThemeDeclared].filter((token) => !allReads.has(token));
    expect(unread.sort()).toEqual([...keptNames].sort());
  });

  it("gives a theme of one's own a default for every token that the rules read", () => {
    const defaults = declared(themes.get("tokens.css")!);
    const missing = [...themeReads]
      .filter(([token, hasFallback]) => !hasFallback && !defaults.has(token))
      .map(([token]) => token)
      .filter((token) => !writtenByGrid.has(token));
    expect(missing).toEqual([]);
  });

  it("declares the same tokens in light and dark", () => {
    expect([...declared(themes.get("light.css")!)].sort()).toEqual(
      [...declared(themes.get("dark.css")!)].sort(),
    );
  });

  it("declares no property twice in one rule", () => {
    for (const [file, root] of themes) {
      root.walkRules((rule: Rule) => {
        const props = rule.nodes.flatMap((node) => (node.type === "decl" ? [node.prop] : []));
        const twice = props.filter((prop, index) => props.indexOf(prop) !== index);
        expect(twice, `${file}: ${rule.selector}`).toEqual([]);
      });
    }
  });

  // With rules in a layer, a reset for `*` or a preflight of an app takes the padding and the lines of the grid.
  it("keeps the token declarations, and nothing else, in `@layer bmesh`", () => {
    for (const [file, root] of themes) {
      root.walkAtRules("layer", (layer) => {
        expect(layer.params, file).toBe("bmesh");
        layer.walkDecls((decl) => {
          expect(decl.prop, file).toMatch(/^--bmesh-/);
        });
      });
    }
    const outside = (file: string): string[] =>
      themes
        .get(file)!
        .nodes.filter((node) => node.type !== "comment")
        .filter((node) => (node as AtRule).name !== "layer" && (node as AtRule).name !== "import")
        .map((node) => String(node));
    for (const file of [
      "light.css",
      "dark.css",
      "density-compact.css",
      "density-comfortable.css",
    ]) {
      expect(outside(file), file).toEqual([]);
    }
    for (const file of ["rules.css", "conditional.css", "finance.css", "print.css"]) {
      themes.get(file)!.walkAtRules("layer", () => {
        expect.unreachable(`${file} has a layer`);
      });
    }
    themes.get("tokens.css")!.walkRules((rule) => {
      if (rule.selector !== ":where(:root)") return;
      let parent: Node | undefined = rule.parent;
      while (parent?.type === "atrule" && (parent as AtRule).name !== "layer") {
        parent = parent.parent;
      }
      expect((parent as AtRule | undefined)?.params).toBe("bmesh");
    });
  });

  it("sets nothing but custom properties in light and dark", () => {
    for (const file of ["light.css", "dark.css"]) {
      themes.get(file)!.walkDecls((decl) => {
        expect(decl.prop, file).toMatch(/^--bmesh-/);
      });
    }
  });

  // An app may put the themes into a layer (`layer(bmesh)`), which every declaration outside a layer wins over.
  it("keeps what a theme overrides of the structural styles in a layer that the recipe names first", () => {
    const layers: string[] = [];
    const panes: string[] = [];
    structural[0]!.walkAtRules("layer", (layer) => {
      layers.push(layer.params);
    });
    structural[0]!.walkDecls("background", (decl) => {
      if ((decl.parent as Rule).selector !== ".bmesh-pane") return;
      panes.push((decl.parent!.parent as AtRule).params);
    });
    // Its name does not start with `bmesh.`: loaded first, it would put `bmesh` before a preflight's layer.
    expect(layers).toEqual(["bmesh-structural-fallback"]);
    expect(panes).toEqual(["bmesh-structural-fallback"]);
    expect(docs).toContain("@layer theme, base, bmesh-structural-fallback, bmesh, components");
  });

  it("maps a theme of one's own with tokens that exist", () => {
    const example = docs.split("## A theme of your own")[1]!.split("\n## ")[0]!;
    const used = [...example.matchAll(/^\s*(--bmesh-[a-z0-9-]+):/gm)].map(([, token]) => token!);
    expect(used.length).toBeGreaterThan(10);
    expect(used.filter((token) => !documented.has(token))).toEqual([]);
    expect(tokensIn(example).length).toBeGreaterThan(10);
  });
});
