import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The examples nav (`.examples-nav*`) is harness chrome rendered OUTSIDE the themed
// `[data-hbfs-grid-theme]` subtree (it sits above `<main>` at `.examples-layout` level). Outside
// that subtree the `--hbfs-grid-color-*` tokens resolve through `@hbfs-grid/themes/tokens.css`
// `:root`, where `--hbfs-grid-color-muted: GrayText` (~#808080 ≈ 3.9:1 on the nav surface — below
// WCAG AA 4.5:1). The fix is to give every nav TEXT element an explicit, theme-independent color
// that meets AA. This test reads the app stylesheet and guards that regression.
const css = readFileSync(fileURLToPath(new URL("./harness.css", import.meta.url)), "utf8");

// Minimal sRGB relative-luminance / contrast-ratio per WCAG 2.x.
const channel = (eight: number): number => {
  const c = eight / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex: string): number => {
  const value = hex.replace("#", "");
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};
const contrast = (a: string, b: string): number => {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
};

/** Extract the body of a single CSS rule by its exact selector text. */
const ruleBody = (selector: string): string => {
  const start = css.indexOf(`${selector} {`);
  expect(start, `rule for "${selector}" not found`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
};

/** First explicit `#rrggbb` literal of a declared property inside a rule body, if any. */
const hexProp = (body: string, prop: string): string | undefined =>
  body.match(new RegExp(`${prop}\\s*:[^;]*?(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();

// The opaque backgrounds nav text actually paints on, regardless of theme tokens.
const NAV_BG = "#f7f8fa"; // .examples-nav background
const SURFACE_BG = "#ffffff"; // hover / active-link background

describe("examples harness nav contrast", () => {
  it("group headings use an explicit AA-passing color, not the muted theme token", () => {
    const body = ruleBody(".examples-nav-group-heading");
    // Must NOT lean on the muted token, which falls back to GrayText (sub-AA) outside the theme.
    expect(body).not.toMatch(/var\(\s*--hbfs-grid-color-muted/);
    const color = hexProp(body, "color");
    expect(color, "explicit heading color").toBeDefined();
    expect(contrast(color as string, NAV_BG)).toBeGreaterThanOrEqual(4.5);
  });

  it("the nav title meets AA on the nav surface", () => {
    const color = hexProp(ruleBody(".examples-nav-title"), "color");
    expect(color, "explicit title color").toBeDefined();
    expect(contrast(color as string, NAV_BG)).toBeGreaterThanOrEqual(4.5);
  });

  it("base nav text meets AA on the nav surface", () => {
    const color = hexProp(ruleBody(".examples-nav"), "color");
    expect(color, "explicit base nav color").toBeDefined();
    expect(contrast(color as string, NAV_BG)).toBeGreaterThanOrEqual(4.5);
  });

  it("idle links meet AA on both nav and hover surfaces", () => {
    const color = hexProp(ruleBody(".examples-nav-link"), "color");
    expect(color, "explicit link color").toBeDefined();
    expect(contrast(color as string, NAV_BG)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(color as string, SURFACE_BG)).toBeGreaterThanOrEqual(4.5);
  });

  it("the active link color meets AA on its (white) active background", () => {
    const body = ruleBody(".examples-nav-link[data-active]");
    // Must not resolve through the accent token (system Highlight outside the theme).
    expect(body).not.toMatch(/var\(\s*--hbfs-grid-color-accent/);
    const color = hexProp(body, "color");
    expect(color, "explicit active link color").toBeDefined();
    // The active link paints on the explicit white surface background.
    expect(contrast(color as string, SURFACE_BG)).toBeGreaterThanOrEqual(4.5);
    // …and stays legible on the nav surface for the brief state-transition repaint too.
    expect(contrast(color as string, NAV_BG)).toBeGreaterThanOrEqual(4.5);
  });

  it("no nav text rule resolves color through the muted theme token", () => {
    for (const selector of [
      ".examples-nav",
      ".examples-nav-title",
      ".examples-nav-group-heading",
      ".examples-nav-link",
      ".examples-nav-link[data-active]",
    ]) {
      expect(ruleBody(selector), selector).not.toMatch(/color:\s*var\(--hbfs-grid-color-muted/);
    }
  });
});
