/// <reference types="node" />

import { readFileSync } from "node:fs";
import postcss from "postcss";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("finance.css", import.meta.url), "utf8");

const selectors = (): string[] => {
  const found: string[] = [];
  postcss.parse(css).walkRules((rule) => {
    found.push(rule.selector);
  });
  return found;
};

describe("@hbfs-grid/themes finance.css", () => {
  it("uses only zero-specificity :where() selectors", () => {
    const found = selectors();
    expect(found.length).toBeGreaterThan(0);
    for (const selector of found) {
      // Comma-separated selector lists must have every selector wrapped in :where().
      for (const part of selector.split(",")) {
        expect(part.trim().startsWith(":where(")).toBe(true);
      }
    }
  });

  it("defines a tone badge rule for every finance tone", () => {
    for (const tone of ["danger", "success", "warning", "info", "neutral"]) {
      expect(css).toContain(`.hbfs-grid-cell-tone-${tone}`);
      expect(css).toContain(`var(--hbfs-grid-tone-${tone}-bg)`);
      expect(css).toContain(`var(--hbfs-grid-tone-${tone}-fg)`);
      expect(css).toContain(`var(--hbfs-grid-tone-${tone}-border)`);
    }
  });

  it("binds the confidence fill to --hbfs-grid-confidence-value", () => {
    expect(css).toContain("--hbfs-grid-confidence-value");
    expect(css).toContain(".hbfs-grid-cell-finance-confidence-fill");
  });

  it("defines the four row-convention classes", () => {
    for (const state of ["break", "matched", "pending", "escalated"]) {
      expect(css).toContain(`.hbfs-grid-row-${state}`);
    }
  });

  it("carries no raw hex colors — all colors resolve through tokens", () => {
    // Every color value must come from a --hbfs-grid-* token (var(...)), never a literal hex.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("references only --hbfs-grid-* custom properties", () => {
    const vars = css.match(/var\((--[a-z0-9-]+)/gi) ?? [];
    expect(vars.length).toBeGreaterThan(0);
    for (const reference of vars) {
      expect(reference.startsWith("var(--hbfs-grid-")).toBe(true);
    }
  });
});
