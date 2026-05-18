import { describe, expect, it, vi } from "vitest";
import { clampColumnWidth, commitColumnResizeKey, createColumnResizeSession } from "./resize";

describe("column resize helpers", () => {
  it("clamps widths to the supported column range", () => {
    expect(clampColumnWidth(12)).toBe(40);
    expect(clampColumnWidth(400)).toBe(400);
    expect(clampColumnWidth(1400)).toBe(1000);
  });

  it("tracks pointer deltas and commits the clamped width through the api", () => {
    const api = { setColumnWidth: vi.fn() };
    const resize = createColumnResizeSession({
      api,
      columnId: "amount",
      startClientX: 100,
      startWidth: 120,
    });

    expect(resize.move(135).width).toBe(155);
    expect(resize.move(-200).width).toBe(40);

    resize.commit();

    expect(api.setColumnWidth).toHaveBeenCalledTimes(1);
    expect(api.setColumnWidth).toHaveBeenCalledWith("amount", 40);
  });

  it("uses keyboard deltas of 10px or 50px and commits through the api", () => {
    const api = { setColumnWidth: vi.fn() };

    expect(
      commitColumnResizeKey({
        api,
        columnId: "amount",
        currentWidth: 120,
        key: "ArrowRight",
      }),
    ).toEqual({ handled: true, width: 130 });
    expect(
      commitColumnResizeKey({
        api,
        columnId: "amount",
        currentWidth: 120,
        key: "ArrowLeft",
        shiftKey: true,
      }),
    ).toEqual({ handled: true, width: 70 });
    expect(
      commitColumnResizeKey({
        api,
        columnId: "amount",
        currentWidth: 120,
        key: "Home",
      }),
    ).toEqual({ handled: false, width: 120 });

    expect(api.setColumnWidth).toHaveBeenCalledTimes(2);
    expect(api.setColumnWidth).toHaveBeenNthCalledWith(1, "amount", 130);
    expect(api.setColumnWidth).toHaveBeenNthCalledWith(2, "amount", 70);
  });
});
