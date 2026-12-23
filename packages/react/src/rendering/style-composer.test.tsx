// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createStyleComposer } from "./style-composer";

describe("createStyleComposer", () => {
  it("adds composed classes and removes ones it previously added without touching foreign classes", () => {
    const el = document.createElement("div");
    el.className = "bmesh-row bmesh-row-selected";
    const composer = createStyleComposer(el);

    composer.apply({ classes: ["bmesh-row-tone-danger"], style: undefined });
    expect(el.classList.contains("bmesh-row-tone-danger")).toBe(true);
    expect(el.classList.contains("bmesh-row-selected")).toBe(true);

    composer.apply({ classes: ["bmesh-row-tone-success"], style: undefined });
    expect(el.classList.contains("bmesh-row-tone-danger")).toBe(false);
    expect(el.classList.contains("bmesh-row-tone-success")).toBe(true);
    expect(el.classList.contains("bmesh-row-selected")).toBe(true);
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
      expect(el.getAttribute("data-bmesh-cell-flash")).toBe("up");
      vi.advanceTimersByTime(400);
      expect(el.hasAttribute("data-bmesh-cell-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flashes of one task share a timer; one that flashes again stays, and no timer is left behind", async () => {
    vi.useFakeTimers();
    try {
      const [a, b] = [document.createElement("div"), document.createElement("div")];
      const [first, second] = [createStyleComposer(a), createStyleComposer(b)];
      first.flash("up", 400);
      second.flash("up", 400);
      expect(vi.getTimerCount()).toBe(1);
      await Promise.resolve();
      vi.advanceTimersByTime(300);
      second.flash("down", 400);
      expect(vi.getTimerCount()).toBe(2);
      vi.advanceTimersByTime(100);
      expect(a.hasAttribute("data-bmesh-cell-flash")).toBe(false);
      expect(b.getAttribute("data-bmesh-cell-flash")).toBe("down");
      vi.advanceTimersByTime(299);
      expect(b.hasAttribute("data-bmesh-cell-flash")).toBe(true);
      vi.advanceTimersByTime(1);
      expect(b.hasAttribute("data-bmesh-cell-flash")).toBe(false);
      first.flash("up", 400);
      second.flash("up", 400);
      first.recycle();
      expect(vi.getTimerCount()).toBe(1);
      second.clearFlash();
      expect(vi.getTimerCount()).toBe(0);
      // In the same task, after the batch emptied: a timer of its own.
      first.flash("up", 400);
      vi.advanceTimersByTime(400);
      expect(a.hasAttribute("data-bmesh-cell-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a pending flash timer on recycle and clears all owned classes/styles", () => {
    vi.useFakeTimers();
    try {
      const el = document.createElement("div");
      el.className = "bmesh-row";
      const composer = createStyleComposer(el);
      composer.apply({ classes: ["bmesh-row-tone-info"], style: { opacity: 0.4 } });
      composer.flash("down", 400);
      composer.recycle();
      expect(el.getAttribute("data-bmesh-cell-flash")).toBeNull();
      expect(el.classList.contains("bmesh-row-tone-info")).toBe(false);
      expect(el.style.opacity).toBe("");
      vi.advanceTimersByTime(400);
      expect(el.hasAttribute("data-bmesh-cell-flash")).toBe(false);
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
    composer.apply({ classes: [], style: { "--bmesh-accent": "red" } });
    expect(el.style.getPropertyValue("--bmesh-accent")).toBe("red");
    composer.apply({ classes: [], style: undefined });
    expect(el.style.getPropertyValue("--bmesh-accent")).toBe("");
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
      expect(el.hasAttribute("data-bmesh-cell-flash")).toBe(false);
      second.apply({ classes: [], style: undefined });
      expect(el.hasAttribute("data-bmesh-cell-flash")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
