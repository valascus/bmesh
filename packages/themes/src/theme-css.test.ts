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

describe("@bgrid/themes baseline CSS", () => {
  it("keeps reusable layout and focus baseline rules outside color theme scopes", () => {
    const tokensCss = readThemeCss("tokens.css");
    const label = declarationsFor(tokensCss, ":where(.bgrid-header-cell-label)");
    expect(label.get("flex")).toBe("1 1 auto");
    expect(label.get("min-inline-size")).toBe("0");
    expect(label.get("overflow")).toBe("hidden");
    expect(label.get("text-overflow")).toBe("ellipsis");
    expect(label.get("white-space")).toBe("nowrap");
    const headerCell = declarationsFor(tokensCss, ":where(.bgrid-header-cell)");
    expect(headerCell.get("display")).toBe("flex");
    expect(headerCell.get("align-items")).toBe("center");
    expect(declarationsFor(tokensCss, ":where(.bgrid-row)").get("min-block-size")).toBe(
      "var(--bgrid-row-height)",
    );
    const cellPadding = declarationsFor(
      tokensCss,
      ":where(.bgrid-header-cell),\n:where(.bgrid-cell)",
    );
    expect(cellPadding.get("padding-block")).toBe("var(--bgrid-row-padding-block)");
    expect(cellPadding.get("padding-inline")).toBe("var(--bgrid-cell-padding-inline)");
    expect(declarationsFor(tokensCss, ":where(.bgrid-cell-focused)").get("outline")).toBe(
      "var(--bgrid-cell-focus-outline-width) solid var(--bgrid-cell-focus-outline-color)",
    );
  });

  it("does not duplicate reusable baseline rules in color theme files", () => {
    const lightCss = readThemeCss("light.css");
    const darkCss = readThemeCss("dark.css");

    for (const css of [lightCss, darkCss]) {
      expect(css).not.toContain(".bgrid-header-cell-label");
      expect(css).not.toContain("padding-block: var(--bgrid-row-padding-block)");
      expect(css).not.toContain("min-block-size: var(--bgrid-row-height)");
      expect(css).not.toContain("outline: var(--bgrid-cell-focus-outline-width)");
    }
  });
});
