import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GridApi } from "@bmesh/core";
import { BMeshExportMenu } from "./export-menu";

const downloadBlob = vi.fn((..._args: unknown[]) => {});
const printGrid = vi.fn((..._args: unknown[]) => () => {});

vi.mock("@bmesh/react", () => ({
  usePortalContainer: () => undefined,
  downloadBlob: (...args: unknown[]) => downloadBlob(...args),
  printGrid: (...args: unknown[]) => printGrid(...args),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

interface Row {
  id: string;
}

const makeApi = (
  content: string | Uint8Array = "status\r\nbreak",
  messages?: Readonly<Record<string, string>>,
): GridApi<Row> =>
  ({
    exportData: vi.fn(async () => ({
      ok: true as const,
      value: { format: "csv" as const, content, rowCount: 1 },
    })),
    getSnapshot: () => ({ focusedCell: undefined, messages }),
    setViewport: vi.fn(),
    focusCell: vi.fn(),
  }) as unknown as GridApi<Row>;

describe("BMeshExportMenu", () => {
  it("invokes exportData(csv, all-filtered) and downloads when Export CSV is chosen", async () => {
    const api = makeApi();
    render(<BMeshExportMenu api={api} fileName="rows" />);

    fireEvent.click(screen.getByRole("button", { name: /export/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /csv/i }));

    expect(api.exportData).toHaveBeenCalledWith(
      expect.objectContaining({ format: "csv", scope: "all-filtered" }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(downloadBlob).toHaveBeenCalledWith(
      "status\r\nbreak",
      "rows.csv",
      "text/csv;charset=utf-8",
    );
  });

  it("omits the Excel item when no xlsxBuilder is supplied", () => {
    render(<BMeshExportMenu api={makeApi()} />);
    fireEvent.click(screen.getByRole("button", { name: /export/i }));
    expect(screen.queryByRole("menuitem", { name: /excel/i })).toBeNull();
  });

  it("renders an Excel item when an xlsxBuilder is supplied", () => {
    const xlsxBuilder = vi.fn(async () => new Uint8Array([1, 2, 3]));
    render(<BMeshExportMenu api={makeApi()} xlsxBuilder={xlsxBuilder} />);
    fireEvent.click(screen.getByRole("button", { name: /export/i }));
    expect(screen.getByRole("menuitem", { name: /excel/i })).toBeTruthy();
  });

  it("passes the xlsxBuilder as buildContent when Export Excel is chosen", async () => {
    const xlsxBuilder = vi.fn(async () => new Uint8Array([1, 2, 3]));
    const api = makeApi();
    render(<BMeshExportMenu api={api} xlsxBuilder={xlsxBuilder} />);

    fireEvent.click(screen.getByRole("button", { name: /export/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /excel/i }));

    expect(api.exportData).toHaveBeenCalledWith(
      expect.objectContaining({ format: "xlsx", scope: "all-filtered", buildContent: xlsxBuilder }),
    );
  });

  it("tells the app what came of an export: a file, a refusal, a job", async () => {
    const results = [
      { ok: true, value: { kind: "download", format: "csv", content: "a", rowCount: 1 } },
      { ok: false, error: { kind: "validation", message: "No row is selected." } },
      { ok: true, value: { kind: "job", format: "csv", jobId: "7" } },
    ];
    const onResult = vi.fn();
    const api = makeApi();
    for (const result of results) {
      vi.mocked(api.exportData).mockResolvedValueOnce(result as never);
      const { unmount } = render(<BMeshExportMenu api={api} onResult={onResult} />);
      fireEvent.click(screen.getByRole("button", { name: /export/i }));
      fireEvent.click(await screen.findByRole("menuitem", { name: /csv/i }));
      await vi.waitFor(() => expect(onResult).toHaveBeenLastCalledWith(result));
      unmount();
    }
    expect(onResult).toHaveBeenCalledTimes(3);
    expect(downloadBlob).toHaveBeenCalledTimes(1);
  });

  it("calls printGrid when Print is chosen", async () => {
    const api = makeApi();
    render(<BMeshExportMenu api={api} />);

    fireEvent.click(screen.getByRole("button", { name: /export/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /print/i }));

    expect(printGrid).toHaveBeenCalledWith(api);
  });

  it("reads item labels through the grid message catalog with fallbacks", async () => {
    const api = makeApi("status\r\nbreak", {
      "bmesh.export.menuLabel": "Téléverser",
      "bmesh.export.csv": "CSV export",
    });
    render(<BMeshExportMenu api={api} />);
    expect(screen.getByRole("button", { name: "Téléverser" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Téléverser" }));
    expect(await screen.findByRole("menuitem", { name: "CSV export" })).toBeTruthy();
  });
});
