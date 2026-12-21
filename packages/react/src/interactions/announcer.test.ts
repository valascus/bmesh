import { describe, expect, it } from "vitest";
import { createManualScheduler } from "@bmesh/core/testing";
import { createLiveRegion, LIVE_REGION_CLEAR_MS } from "./announcer";

const fakeElement = () => ({ textContent: "" }) as unknown as HTMLElement;

describe("createLiveRegion (DV-00-8)", () => {
  it("writes textContent imperatively and clears through the injected clock", () => {
    const clock = createManualScheduler();
    const region = createLiveRegion(clock);
    const el = fakeElement();
    region.attach(el);
    region.say("3 rows selected");
    expect(el.textContent).toBe("3 rows selected");
    clock.advance(LIVE_REGION_CLEAR_MS - 1);
    expect(el.textContent).toBe("3 rows selected");
    clock.advance(1);
    expect(el.textContent).toBe("");
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it("defers and keeps sticky text until the next announcement", () => {
    const clock = createManualScheduler();
    const region = createLiveRegion(clock);
    const el = fakeElement();
    region.attach(el);
    region.say("Loading rows", { defer: true, sticky: true });
    expect(el.textContent).toBe("");
    clock.advance(0);
    expect(el.textContent).toBe("Loading rows");
    clock.advance(10 * LIVE_REGION_CLEAR_MS);
    expect(el.textContent).toBe("Loading rows");
    region.say("1 row loaded");
    expect(el.textContent).toBe("1 row loaded");
  });

  it("dispose cancels pending work", () => {
    const clock = createManualScheduler();
    const region = createLiveRegion(clock);
    region.attach(fakeElement());
    region.say("a", { defer: true });
    region.say("b");
    region.dispose();
    expect(clock.pendingTimerCount()).toBe(0);
    expect(region.current()).toBe("");
  });
});

describe("one shared region per document (D-35, E-134)", () => {
  const mount = () => {
    const element = document.createElement("div");
    document.body.append(element);
    return element;
  };

  it("two grids announce through the first region, once per message, and hand over on detach", () => {
    const clock = createManualScheduler();
    const left = createLiveRegion(clock);
    const right = createLiveRegion(clock);
    const leftEl = mount();
    const rightEl = mount();
    left.attach(leftEl);
    right.attach(rightEl);

    right.say("3 rows selected");
    expect(leftEl.textContent).toBe("3 rows selected");
    expect(rightEl.textContent).toBe("");
    // The same text from the other grid in the same burst is not announced twice.
    left.say("3 rows selected");
    expect(leftEl.textContent).toBe("3 rows selected");

    // The speaker unmounts: the other region takes over.
    left.attach(null);
    left.dispose();
    right.say("Sorted by amount");
    expect(rightEl.textContent).toBe("Sorted by amount");
    right.dispose();
    clock.advance(LIVE_REGION_CLEAR_MS);
    expect(clock.pendingTimerCount()).toBe(0);
    leftEl.remove();
    rightEl.remove();
  });
});
