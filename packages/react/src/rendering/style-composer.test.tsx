// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createStyleComposer } from "./style-composer";

describe("createStyleComposer", () => {
  it("adds composed classes and removes ones it previously added without touching foreign classes", () => {
    const el = document.createElement("div");
    el.className = "hbfs-grid-row hbfs-grid-row-selected";
    const composer = createStyleComposer(el);

    composer.apply({ classes: ["hbfs-grid-row-tone-danger"], style: undefined });
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(true);
    expect(el.classList.contains("hbfs-grid-row-selected")).toBe(true);

    composer.apply({ classes: ["hbfs-grid-row-tone-success"], style: undefined });
    expect(el.classList.contains("hbfs-grid-row-tone-danger")).toBe(false);
    expect(el.classList.contains("hbfs-grid-row-tone-success")).toBe(true);
    expect(el.classList.contains("hbfs-grid-row-selected")).toBe(true);
  });

  it("sets composed inline style props and clears props it no longer emits", () => {
    const el = document.createElement("div");
    const composer = createStyleComposer(el);

    composer.apply({ classes: [], style: { opacity: 0.5, fontWeight: 700 } });
    expect(el.style.opacity).toBe("0.5");
    expect(el.style.fontWeight).toBe("700");

    composer.apply({ classes: [], style: { opacity: 0.5 } });
    expect(el.style.opacity).toBe("0.5");
    expect(el.style.fontWeight).toBe("");
  });

  it("writes flash as a data attribute and clears it after the timeout", () => {
    vi.useFakeTimers();
    try {
      const el = document.createElement("div");
      const composer = createStyleComposer(el);
      composer.flash("up", 400);
      expect(el.getAttribute("data-hbfs-grid-cell-flash")).toBe("up");
      vi.advanceTimersByTime(400);
      expect(el.hasAttribute("data-hbfs-grid-cell-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a pending flash timer on recycle and clears all owned classes/styles", () => {
    vi.useFakeTimers();
    try {
      const el = document.createElement("div");
      el.className = "hbfs-grid-row";
      const composer = createStyleComposer(el);
      composer.apply({ classes: ["hbfs-grid-row-tone-info"], style: { opacity: 0.4 } });
      composer.flash("down", 400);
      composer.recycle();
      expect(el.getAttribute("data-hbfs-grid-cell-flash")).toBeNull();
      expect(el.classList.contains("hbfs-grid-row-tone-info")).toBe(false);
      expect(el.style.opacity).toBe("");
      vi.advanceTimersByTime(400);
      expect(el.hasAttribute("data-hbfs-grid-cell-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears every owned style prop when a later apply passes style: undefined", () => {
    const el = document.createElement("div");
    const composer = createStyleComposer(el);
    composer.apply({ classes: [], style: { opacity: 0.5, fontWeight: 700 } });
    composer.apply({ classes: [], style: undefined });
    expect(el.style.opacity).toBe("");
    expect(el.style.fontWeight).toBe("");
  });

  it("passes CSS custom properties through untouched and clears them when dropped", () => {
    const el = document.createElement("div");
    const composer = createStyleComposer(el);
    composer.apply({ classes: [], style: { "--hbfs-grid-accent": "red" } });
    expect(el.style.getPropertyValue("--hbfs-grid-accent")).toBe("red");
    composer.apply({ classes: [], style: undefined });
    expect(el.style.getPropertyValue("--hbfs-grid-accent")).toBe("");
  });

  it("does not flash a recycled node reused for a different row", () => {
    vi.useFakeTimers();
    try {
      const el = document.createElement("div");
      const first = createStyleComposer(el);
      first.flash("up", 400);
      first.recycle();
      // Pool reuse: a fresh composer takes over the same DOM node for a new row.
      const second = createStyleComposer(el);
      vi.advanceTimersByTime(400);
      // The first row's queued flash must never fire on the reused node.
      expect(el.hasAttribute("data-hbfs-grid-cell-flash")).toBe(false);
      second.apply({ classes: [], style: undefined });
      expect(el.hasAttribute("data-hbfs-grid-cell-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
