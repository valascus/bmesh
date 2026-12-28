/// <reference types="node" />

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type Declaration } from "postcss";
import { describe, expect, it } from "vitest";
import allowlistDoc from "../../../docs/STRUCTURAL-CSS-ALLOWLIST.md?raw";
import stylesCss from "./styles.css?raw";

// The property-allowlist audit below consumes the `?raw` import. The structural box-model
// assertions ("structural row box-model") need the real CSS text, but in the happy-dom Vitest
// project the CSS `?raw` transform resolves to an empty string (CSS is handled by the env's
// pipeline), so read the file off disk for those checks (Vitest runs with the repo root as cwd).
const stylesCssOnDisk = readFileSync(
  resolve(process.cwd(), "packages/react/src/styles.css"),
  "utf8",
);

export const allowlistVersion = "phase-06-v1";

const bannedVisualProperties = new Set([
  "color",
  "background",
  "background-color",
  "border",
  "border-color",
  "border-block",
  "border-block-color",
  "border-block-start",
  "border-block-start-color",
  "border-block-end",
  "border-block-end-color",
  "border-inline",
  "border-inline-color",
  "border-inline-start",
  "border-inline-start-color",
  "border-inline-end",
  "border-inline-end-color",
  "font-family",
  "font-size",
  "font-weight",
  "outline",
  "outline-color",
  "outline-style",
  "outline-width",
  "box-shadow",
  "text-shadow",
  "transform",
  "filter",
  "opacity",
  "text-align",
]);

const allowedStructuralProperties = new Set([
  "block-size",
  "box-sizing",
  "clip",
  "clip-path",
  "contain",
  "content",
  "cursor",
  "display",
  "flex",
  "grid-template-columns",
  "grid-template-rows",
  "inline-size",
  "inset-block",
  "inset-block-end",
  "inset-block-start",
  "inset-inline-end",
  "inset-inline-start",
  "margin",
  "min-block-size",
  "min-inline-size",
  "overflow",
  "pointer-events",
  "position",
  "touch-action",
  "user-select",
  "-webkit-user-select",
  "white-space",
  "z-index",
]);

const paddingProperties = new Set([
  "padding",
  "padding-block",
  "padding-block-end",
  "padding-block-start",
  "padding-bottom",
  "padding-inline",
  "padding-inline-end",
  "padding-inline-start",
  "padding-left",
  "padding-right",
  "padding-top",
]);

const isZeroPadding = (value: string): boolean => {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (!normalized) return false;
  return normalized.split(" ").every((part) => /^0(?:\.0+)?(?:px|rem|em|%)?$/.test(part));
};

const isAllowedDeclaration = (decl: Declaration): boolean => {
  const property = decl.prop.toLowerCase();
  if (property.startsWith("--bmesh-")) return true;
  if (paddingProperties.has(property)) return isZeroPadding(decl.value);
  if (property === "outline-offset") {
    return /^var\(--bmesh-[^)]+\)$/.test(decl.value.trim());
  }
  return allowedStructuralProperties.has(property) && !bannedVisualProperties.has(property);
};

describe("structural styles.css audit", () => {
  it("contains only structural declarations from the Phase 6 allowlist", () => {
    const root = postcss.parse(stylesCss, { from: "packages/react/src/styles.css" });
    const violations: string[] = [];

    root.walkDecls((decl) => {
      if (isAllowedDeclaration(decl)) return;
      const location = `${decl.source?.start?.line ?? "?"}:${decl.source?.start?.column ?? "?"}`;
      violations.push(`${location} ${decl.prop}: ${decl.value}`);
    });

    expect(violations).toEqual([]);
  });

  it("documents the generated Phase 6 allowlist version", () => {
    expect(allowlistDoc).toContain(`allowlistVersion = "${allowlistVersion}"`);
  });

  it("keeps the documented property lists in sync with the audit sets", () => {
    for (const property of bannedVisualProperties) {
      expect(allowlistDoc).toContain(`\`${property}\``);
    }
    for (const property of allowedStructuralProperties) {
      expect(allowlistDoc).toContain(`\`${property}\``);
    }
    for (const property of paddingProperties) {
      expect(allowlistDoc).toContain(`\`${property}\``);
    }
  });
});

describe("the direction of the text", () => {
  // A minifier writes a list of languages in place of `:dir(rtl)` for Chrome before 120, the default target of
  // Vite, and nothing on a dev server shows it (`bmesh-dist-build.spec.ts` does).
  it("no style of a package asks `:dir()`, but for `dir=auto` and the host of a shadow root, which nothing else can tell", () => {
    const found: string[] = [];
    for (const name of readdirSync(resolve(process.cwd(), "packages"))) {
      const dir = resolve(process.cwd(), "packages", name, "src");
      for (const file of readdirSync(dir).filter((each) => each.endsWith(".css"))) {
        postcss.parse(readFileSync(resolve(dir, file), "utf8")).walkRules(({ selector }) => {
          if (selector.includes(":dir(")) found.push(`${name}: ${selector}`);
        });
      }
    }
    expect(found).toEqual(["react: :host(:dir(rtl))", 'react: [dir="auto"]:dir(rtl)']);
  });
});

const collectRule = (selector: string): Record<string, string> => {
  const root = postcss.parse(stylesCssOnDisk, { from: "packages/react/src/styles.css" });
  const declarations: Record<string, string> = {};
  root.walkRules((rule) => {
    const selectors = rule.selector.split(",").map((part) => part.trim());
    if (!selectors.includes(selector)) return;
    rule.walkDecls((decl) => {
      declarations[decl.prop.toLowerCase()] = decl.value.trim().toLowerCase();
    });
  });
  return declarations;
};

describe("structural row box-model", () => {
  // selected-row-visual: the painted row must absorb the themed 1px border-block-end inside the
  // positioner's exact row height instead of adding it on top (content-box -> 33px in a 32px slot).
  it("border-boxes the data row so the themed border fits inside the row height", () => {
    const rule = collectRule(".bmesh-row");
    expect(rule["box-sizing"]).toBe("border-box");
    expect(rule["block-size"]).toBe("100%");
  });

  it("border-boxes the group and pinned row variants", () => {
    const rule = collectRule(".bmesh-group-row");
    expect(rule["box-sizing"]).toBe("border-box");
  });

  it("border-boxes the detail row variant", () => {
    const rule = collectRule(".bmesh-detail-row");
    expect(rule["box-sizing"]).toBe("border-box");
  });

  // shift-text-select: pointer range/shift selection must not drag a native text highlight.
  it("suppresses native text selection on the row body", () => {
    const rule = collectRule(".bmesh-row");
    expect(rule["user-select"]).toBe("none");
    expect(rule["-webkit-user-select"]).toBe("none");
  });

  it("suppresses native text selection on cells and header cells", () => {
    const rule = collectRule(".bmesh-cell");
    expect(rule["user-select"]).toBe("none");
    expect(rule["-webkit-user-select"]).toBe("none");
  });

  it("suppresses native text selection on group and pinned rows", () => {
    const rule = collectRule(".bmesh-group-row");
    expect(rule["user-select"]).toBe("none");
    expect(rule["-webkit-user-select"]).toBe("none");
  });
});
