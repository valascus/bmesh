import postcss, { type Declaration } from "postcss";
import { describe, expect, it } from "vitest";
import allowlistDoc from "../../../docs/STRUCTURAL-CSS-ALLOWLIST.md?raw";
import stylesCss from "./styles.css?raw";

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
  if (property.startsWith("--hbfs-grid-")) return true;
  if (paddingProperties.has(property)) return isZeroPadding(decl.value);
  if (property === "outline-offset") {
    return /^var\(--hbfs-grid-[^)]+\)$/.test(decl.value.trim());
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
