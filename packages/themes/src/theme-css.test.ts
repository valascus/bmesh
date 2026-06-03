/// <reference types="node" />

import { readFileSync } from "node:fs";
import postcss, { type Declaration } from "postcss";
import { describe, expect, it } from "vitest";

const readThemeCss = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");

const declarationsFor = (css: string, selector: string): Map<string, string> => {
  const declarations = new Map<string, string>();
  const root = postcss.parse(css);
  root.walkRules((rule) => {
    if (rule.selector !== selector) return;
    rule.walkDecls((decl: Declaration) => {
      declarations.set(decl.prop, decl.value);
    });
  });
  return declarations;
};

describe("@hbfs-grid/themes baseline CSS", () => {
  it("keeps reusable layout and focus baseline rules outside color theme scopes", () => {
    const tokensCss = readThemeCss("tokens.css");
    const label = declarationsFor(tokensCss, ":where(.hbfs-grid-header-cell-label)");
    expect(label.get("flex")).toBe("1 1 auto");
    expect(label.get("min-inline-size")).toBe("0");
    expect(label.get("overflow")).toBe("hidden");
    expect(label.get("text-overflow")).toBe("ellipsis");
    expect(label.get("white-space")).toBe("nowrap");
    const headerCell = declarationsFor(tokensCss, ":where(.hbfs-grid-header-cell)");
    expect(headerCell.get("display")).toBe("flex");
    expect(headerCell.get("align-items")).toBe("center");
    expect(declarationsFor(tokensCss, ":where(.hbfs-grid-row)").get("min-block-size")).toBe(
      "var(--hbfs-grid-row-height)",
    );
    const cellPadding = declarationsFor(
      tokensCss,
      ":where(.hbfs-grid-header-cell),\n:where(.hbfs-grid-cell)",
    );
    expect(cellPadding.get("padding-block")).toBe("var(--hbfs-grid-row-padding-block)");
    expect(cellPadding.get("padding-inline")).toBe("var(--hbfs-grid-cell-padding-inline)");
    expect(declarationsFor(tokensCss, ":where(.hbfs-grid-cell-focused)").get("outline")).toBe(
      "var(--hbfs-grid-cell-focus-outline-width) solid var(--hbfs-grid-cell-focus-outline-color)",
    );
  });

  it("does not duplicate reusable baseline rules in color theme files", () => {
    const lightCss = readThemeCss("light.css");
    const darkCss = readThemeCss("dark.css");

    for (const css of [lightCss, darkCss]) {
      expect(css).not.toContain(".hbfs-grid-header-cell-label");
      expect(css).not.toContain("padding-block: var(--hbfs-grid-row-padding-block)");
      expect(css).not.toContain("min-block-size: var(--hbfs-grid-row-height)");
      expect(css).not.toContain("outline: var(--hbfs-grid-cell-focus-outline-width)");
    }
  });

  it("defines the flash duration token in tokens.css and not in theme files", () => {
    const tokensCss = readThemeCss("tokens.css");
    expect(declarationsFor(tokensCss, ":where(:root)").get("--hbfs-grid-cell-flash-duration")).toBe(
      "600ms",
    );
    for (const file of ["light.css", "dark.css"]) {
      expect(readThemeCss(file)).not.toContain("--hbfs-grid-cell-flash-duration:");
    }
  });

  it("defines up/down flash colors and a reduced-motion guard in each theme scope", () => {
    for (const file of ["light.css", "dark.css"]) {
      const css = readThemeCss(file);
      expect(css).toContain('[data-hbfs-grid-cell-flash="up"]');
      expect(css).toContain('[data-hbfs-grid-cell-flash="down"]');
      expect(css).toContain('[data-hbfs-grid-cell-flash="neutral"]');
      expect(css).toContain("@keyframes");
      expect(css).toContain("prefers-reduced-motion");
    }
  });

  it("declares the zebra and column-divider tokens transparently in the unstyled root baseline", () => {
    const tokensCss = readThemeCss("tokens.css");
    const root = declarationsFor(tokensCss, ":where(:root)");
    // The unstyled baseline must not paint striping or dividers — only theme scopes opt in.
    expect(root.get("--hbfs-grid-row-stripe-bg")).toBe("transparent");
    expect(root.get("--hbfs-grid-column-divider-color")).toBe("transparent");
  });

  it("gives each color theme a concrete (non-transparent) zebra and divider token value", () => {
    for (const file of ["light.css", "dark.css"]) {
      const css = readThemeCss(file);
      const scope = declarationsFor(
        css,
        `:where([data-hbfs-grid-theme="${file === "light.css" ? "light" : "dark"}"])`,
      );
      const stripe = scope.get("--hbfs-grid-row-stripe-bg");
      const divider = scope.get("--hbfs-grid-column-divider-color");
      expect(stripe).toBeDefined();
      expect(stripe).not.toBe("transparent");
      expect(divider).toBeDefined();
      expect(divider).not.toBe("transparent");
    }
  });

  it("applies banded (zebra) striping to odd data rows via a row-parity hook in each theme", () => {
    for (const file of ["light.css", "dark.css"]) {
      const css = readThemeCss(file);
      // Striping must key off a parity attribute (rows are virtualized + absolutely positioned,
      // so :nth-child cannot drive it).
      expect(css).toContain('data-hbfs-grid-row-parity="odd"');
      expect(css).toContain("var(--hbfs-grid-row-stripe-bg)");
    }
  });

  it("keeps selected/hover row backgrounds at higher specificity than the zebra stripe", () => {
    // The zebra rule uses zero-specificity :where(); selected/hover use non-:where() class
    // selectors so they always win over the stripe.
    for (const file of ["light.css", "dark.css"]) {
      const css = readThemeCss(file);
      const theme = file === "light.css" ? "light" : "dark";
      expect(css).toContain(`[data-hbfs-grid-theme="${theme}"] .hbfs-grid-row-selected`);
      expect(css).toContain(`[data-hbfs-grid-theme="${theme}"] .hbfs-grid-row:hover`);
    }
  });

  it("applies a vertical column divider to cells and header cells in each theme", () => {
    for (const file of ["light.css", "dark.css"]) {
      const css = readThemeCss(file);
      expect(css).toContain("border-inline-end");
      expect(css).toContain("var(--hbfs-grid-column-divider-color)");
    }
  });

  it("makes the selected-row background cover the full row in each theme", () => {
    // The selected row paints over the parity stripe and reads as one band; the visual fix
    // ensures the selected background also covers pinned rows.
    for (const file of ["light.css", "dark.css"]) {
      const css = readThemeCss(file);
      expect(css).toContain(".hbfs-grid-row-selected");
      // Selected styling must also reach pinned rows so the band is consistent across panes.
      expect(css).toContain(".hbfs-grid-pinned-row.hbfs-grid-row-selected");
    }
  });
});
