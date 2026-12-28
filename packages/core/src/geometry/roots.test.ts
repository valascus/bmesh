// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { activeElementOf, isRtlAt, listenAround, rootsOf } from "./roots";

/** A button in a shadow root, which is in a shadow root of the page. */
const nest = (mode: ShadowRootMode = "open") => {
  const outer = document.body.appendChild(document.createElement("section"));
  const middle = outer.attachShadow({ mode }).appendChild(document.createElement("section"));
  const inner = middle.attachShadow({ mode });
  const button = inner.appendChild(document.createElement("button"));
  return { outer, middle, inner, button };
};

describe("roots around an element", () => {
  afterEach(() => {
    document.body.replaceChildren();
    document.documentElement.removeAttribute("dir");
  });

  it("are the shadow roots from the inside out, then the document", () => {
    const { inner, middle, button } = nest("closed");
    expect(rootsOf(button)).toEqual([inner, middle.getRootNode(), document]);
    expect(rootsOf(document.body)).toEqual([document]);
    expect(rootsOf(document)).toEqual([document]);
    expect(rootsOf(document.createElement("p"))).toEqual([document]); // in no document yet
  });

  it("tell who has the focus: inside, outside of it, and nobody", () => {
    const { inner, button } = nest();
    const beside = document.body.appendChild(document.createElement("input"));
    Object.defineProperty(inner, "activeElement", { configurable: true, value: button });
    expect(activeElementOf(button)).toBe(button);
    Object.defineProperty(inner, "activeElement", { configurable: true, value: null });
    beside.focus();
    expect(activeElementOf(button)).toBe(beside);
    beside.blur();
    expect(activeElementOf(button)).toBe(document.body);
  });

  it("have the direction of the nearest `dir`", () => {
    const { outer, middle, button } = nest();
    expect(isRtlAt(button)).toBe(false);
    expect(isRtlAt(null)).toBe(false);
    document.documentElement.dir = "rtl";
    expect(isRtlAt(button)).toBe(true);
    outer.dir = "ltr";
    expect(isRtlAt(button)).toBe(false);
    middle.dir = "rtl";
    expect(isRtlAt(button)).toBe(true);
  });

  // Browsers say of an event from inside that it is about the host, which happy-dom does not do: that an event which
  // passes all roots is heard once is for `bmesh-shadow-root.spec.ts`.
  it("hear what stays in the inner root and what is outside, and nothing after the signal", () => {
    const { outer, button } = nest();
    const beside = document.body.appendChild(document.createElement("input"));
    const heard: (EventTarget | null)[] = [];
    const listening = new AbortController();
    listenAround(button, "focusin", ({ target }) => void heard.push(target), listening.signal);
    button.dispatchEvent(new Event("focusin", { bubbles: true, composed: false }));
    expect(heard).toEqual([button]);
    beside.dispatchEvent(new Event("focusin", { bubbles: true, composed: true }));
    expect(heard).toEqual([button, beside]);
    outer.dispatchEvent(new Event("focusin", { bubbles: true, composed: true })); // of the host itself
    expect(heard).toEqual([button, beside, outer]);
    listening.abort();
    beside.dispatchEvent(new Event("focusin", { bubbles: true, composed: true }));
    expect(heard).toHaveLength(3);
  });
});
