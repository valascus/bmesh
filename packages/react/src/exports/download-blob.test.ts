import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadBlob } from "./download-blob";

describe("downloadBlob", () => {
  afterEach(() => vi.restoreAllMocks());

  it("creates an object URL, clicks an anchor, and revokes the URL", () => {
    const createObjectURL = vi.fn(() => "blob:mock");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    downloadBlob("status,amount\r\nbreak,30", "export.csv", "text/csv");

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock");
    vi.unstubAllGlobals();
  });

  it("passes a Blob/Uint8Array through to createObjectURL unchanged", () => {
    const createObjectURL = vi.fn((_blob: Blob): string => "blob:mock");
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const bytes = new Uint8Array([1, 2, 3]);
    downloadBlob(bytes, "export.xlsx");

    const arg = createObjectURL.mock.calls[0]?.[0];
    expect(arg).toBeInstanceOf(Blob);
    vi.unstubAllGlobals();
  });
});
