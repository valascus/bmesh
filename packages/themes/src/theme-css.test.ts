/// <reference types="node" />

import { readFileSync } from "node:fs";
import postcss, { type Declaration } from "postcss";
import { describe, expect, it } from "vitest";

const readThemeCss = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");

const declarationsFor = (css: string, selector: string): Map<string, string> => {
  const declarations = new Map<string, string>();
  const root = postcss.parse(css);
  root.walkRules((rule) => {
    // A selector list is indented inside `@layer`.
    if (rule.selector.replace(/\r?\n\s*/g, "\n") !== selector) return;
    rule.walkDecls((decl: Declaration) => {
      declarations.set(decl.prop, decl.value);
    });
  });
  return declarations;
};

describe("@bmesh/themes baseline CSS", () => {
  it("keeps reusable layout and focus baseline rules outside color theme scopes", () => {
    const tokensCss = readThemeCss("tokens.css");
    const label = declarationsFor(tokensCss, ":where(.bmesh-header-cell-label)");
    expect(label.get("flex")).toBe("1 1 auto");
    expect(label.get("min-inline-size")).toBe("0");
    expect(label.get("overflow")).toBe("hidden");
    expect(label.get("text-overflow")).toBe("ellipsis");
    expect(label.get("white-space")).toBe("nowrap");
    const headerCell = declarationsFor(tokensCss, ":where(.bmesh-header-cell)");
    expect(headerCell.get("display")).toBe("flex");
    expect(headerCell.get("align-items")).toBe("center");
    expect(declarationsFor(tokensCss, ":where(.bmesh-row)").get("min-block-size")).toBe(
      "var(--bmesh-row-height)",
    );
    const cellPadding = declarationsFor(
      tokensCss,
      ":where(.bmesh-header-cell),\n:where(.bmesh-cell)",
    );
    expect(cellPadding.get("padding-block")).toBe("var(--bmesh-row-padding-block)");
    expect(cellPadding.get("padding-inline")).toBe("var(--bmesh-cell-padding-inline)");
    expect(declarationsFor(tokensCss, ":where(.bmesh-cell-focused)").get("outline")).toBe(
      "var(--bmesh-cell-focus-outline-width) solid var(--bmesh-cell-focus-outline-color)",
    );
  });

  it("T-RN-23 asks `:has()` of single cells only, never of a grid or a row", () => {
    // The browser asks it again of every element above one that comes or goes: on a grid or a row that is
    // work for all rows in every scroll frame (docs/benchmarks/items-page.md).
    const leaves = [
      ".bmesh-actions-cell",
      ":where(.bmesh-header-cell-controls)",
      ":where(.bmesh-header-cell-controls",
      ":where(.bmesh-header-cell", // no row is in a header cell
    ];
    const files = [
      "../../react/src/styles.css",
      "tokens.css",
      "rules.css",
      "light.css",
      "dark.css",
      "finance.css",
    ];
    let found = 0;
    for (const file of files) {
      postcss.parse(readThemeCss(file)).walkRules(({ selector }) => {
        for (const [, before] of selector.matchAll(/(\S*?)(?::not\()?:has\(/g)) {
          found += 1;
          expect(leaves, `${file}: ${selector}`).toContain(before);
        }
      });
    }
    expect(found).toBeGreaterThan(0);
  });

  it("does not duplicate reusable baseline rules in color theme files", () => {
    for (const file of ["rules.css", "light.css", "dark.css"]) {
      const css = readThemeCss(file);
      expect(css).not.toContain(".bmesh-header-cell-label");
      expect(css).not.toContain("padding-block: var(--bmesh-row-padding-block)");
      expect(css).not.toContain("min-block-size: var(--bmesh-row-height)");
      expect(css).not.toContain("outline: var(--bmesh-cell-focus-outline-width)");
    }
  });

  it("defines the flash duration token in tokens.css and not in theme files", () => {
    const tokensCss = readThemeCss("tokens.css");
    expect(declarationsFor(tokensCss, ":where(:root)").get("--bmesh-cell-flash-duration")).toBe(
      "600ms",
    );
    for (const file of ["light.css", "dark.css"]) {
      expect(readThemeCss(file)).not.toContain("--bmesh-cell-flash-duration:");
    }
  });

  it("defines up/down flash colors and a reduced-motion guard once, for every theme", () => {
    const css = readThemeCss("rules.css");
    expect(css).toContain('[data-bmesh-cell-flash="up"]');
    expect(css).toContain('[data-bmesh-cell-flash="down"]');
    expect(css).toContain('[data-bmesh-cell-flash="neutral"]');
    expect(css).toContain("@keyframes");
    expect(css).toContain("prefers-reduced-motion");
    for (const file of ["light.css", "dark.css"]) {
      expect(readThemeCss(file)).toContain('@import "./rules.css";');
    }
  });

  it("declares the zebra and column-divider tokens transparently in the unstyled root baseline", () => {
    const tokensCss = readThemeCss("tokens.css");
    const root = declarationsFor(tokensCss, ":where(:root)");
    // The unstyled baseline must not paint striping or dividers — only theme scopes opt in.
    expect(root.get("--bmesh-row-stripe-bg")).toBe("transparent");
    expect(root.get("--bmesh-column-divider-color")).toBe("transparent");
  });

  it("gives each color theme a concrete (non-transparent) zebra and divider token value", () => {
    for (const file of ["light.css", "dark.css"]) {
      const css = readThemeCss(file);
      const scope = declarationsFor(
        css,
        `:where([data-bmesh-theme="${file === "light.css" ? "light" : "dark"}"])`,
      );
      const stripe = scope.get("--bmesh-row-stripe-bg");
      const divider = scope.get("--bmesh-column-divider-color");
      expect(stripe).toBeDefined();
      expect(stripe).not.toBe("transparent");
      expect(divider).toBeDefined();
      expect(divider).not.toBe("transparent");
    }
  });

  it("applies banded (zebra) striping to odd data rows via a row-parity hook", () => {
    // Striping must key off a parity attribute (rows are virtualized + absolutely positioned,
    // so :nth-child cannot drive it).
    const css = readThemeCss("rules.css");
    expect(css).toContain('data-bmesh-row-parity="odd"');
    expect(css).toContain("var(--bmesh-row-stripe-bg)");
  });

  it("keeps selected/hover row backgrounds at higher specificity than the zebra stripe", () => {
    // The zebra rule uses zero-specificity :where(); selected/hover use non-:where() class
    // selectors so they always win over the stripe.
    const css = readThemeCss("rules.css");
    expect(css).toContain("[data-bmesh-theme] .bmesh-row-selected");
    expect(css).toContain("[data-bmesh-theme] .bmesh-row:hover");
  });

  it("applies a vertical column divider to cells and header cells", () => {
    const css = readThemeCss("rules.css");
    expect(css).toContain("border-inline-end");
    expect(css).toContain("var(--bmesh-column-divider-color)");
  });

  it("makes the selected-row background cover the full row", () => {
    // The selected row paints over the parity stripe and reads as one band; the visual fix
    // ensures the selected background also covers pinned rows.
    const css = readThemeCss("rules.css");
    expect(css).toContain(".bmesh-row-selected");
    // Selected styling must also reach pinned rows so the band is consistent across panes.
    expect(css).toContain(".bmesh-pinned-row.bmesh-row-selected");
  });

  it("paints the parts of base-ui without specificity, so that a class of an app wins", () => {
    const parts =
      /bulk-toolbar|toolbar-selection|selection-room|select-all-banner|filter-chip|column-filter|export-menu|confirm-/;
    let found = 0;
    for (const file of ["tokens.css", "rules.css"]) {
      postcss.parse(readThemeCss(file)).walkRules((rule) => {
        if (!parts.test(rule.selector)) return;
        found += 1;
        // Nothing but combinators is left beside `:where(…)` and pseudo-elements, which a `:where` cannot hold.
        let rest = rule.selector;
        for (let last = ""; last !== rest;) {
          last = rest;
          rest = rest.replace(/(:where|:is|:not)?\([^()]*\)/g, (all, name) =>
            name === ":where" ? "" : all.replace(/[()]/g, "").replace(/::/g, "PSEUDO"),
          );
        }
        expect(rest.replace(/::[a-z-]+/g, "").replace(/[\s,>+~]/g, ""), rule.selector).toBe("");
        expect(rest, rule.selector).not.toContain("PSEUDO");
      });
    }
    expect(found).toBeGreaterThan(30);
  });
});
