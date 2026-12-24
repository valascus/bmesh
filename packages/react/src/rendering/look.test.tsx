// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { densityOf, type GridApi } from "@bmesh/core";
import { BMesh } from "../components/bmesh";
import { useGridApi } from "../hooks/use-grid-api";
import {
  makeCountingAdapter,
  settleReal,
  testGetRowId,
  type TestRow,
} from "../hooks/test-adapters";
import type { Density, LookOptions } from "../types/shell-contracts";
import { rootLookAttributes } from "./look";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

afterEach(cleanup);

interface Props {
  density?: Density | undefined;
  look?: Partial<LookOptions> | undefined;
}

const Harness = ({
  adapter,
  props,
  onApi,
}: {
  adapter: ReturnType<typeof makeCountingAdapter>["adapter"];
  props: Props;
  onApi: (api: GridApi<TestRow>) => void;
}) => {
  const api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId, ...props });
  onApi(api);
  return <BMesh api={api} aria-label="Items" />;
};

const rootOf = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>('[data-bmesh-part="root"]')!;

describe("rootLookAttributes", () => {
  it("maps the look onto Root data attributes", () => {
    expect(rootLookAttributes({ banded: true, lines: "all" })).toEqual({
      "data-look-banded": "true",
      "data-look-lines": "all",
    });
  });
});

describe("runtime density and look (D-26, R-PRO-21)", () => {
  it("controlled density/look props apply in place: attributes, CSS variables, 0 fetches (T-FD-04)", async () => {
    const { adapter, stats } = makeCountingAdapter();
    let api: GridApi<TestRow> | undefined;
    const onApi = (next: GridApi<TestRow>) => (api = next);
    const { container, rerender } = render(
      <Harness
        adapter={adapter}
        props={{ density: { rowHeight: 28 }, look: { banded: true, lines: "all" } }}
        onApi={onApi}
      />,
    );
    await act(async () => {
      await settleReal();
    });
    const first = api!;
    const root = rootOf(container);
    expect(root.getAttribute("data-look-banded")).toBe("true");
    expect(root.getAttribute("data-look-lines")).toBe("all");
    expect(root.style.getPropertyValue("--bmesh-row-height")).toBe("28px");
    expect(root.style.getPropertyValue("--bmesh-header-height")).toBe("32px");
    expect(api!.getSnapshot().viewport.rowHeight).toBe(28);
    const requests = stats.requests;

    for (const [rowHeight, headerHeight, banded, lines] of [
      [36, 36, false, "none"],
      [44, 40, true, "horizontal"],
      [24, 28, false, "all"],
    ] as const) {
      rerender(
        <Harness
          adapter={adapter}
          props={{ density: { rowHeight, headerHeight }, look: { banded, lines } }}
          onApi={onApi}
        />,
      );
      await act(async () => {
        await settleReal();
      });
      expect(root.style.getPropertyValue("--bmesh-row-height")).toBe(`${rowHeight}px`);
      expect(root.style.getPropertyValue("--bmesh-header-height")).toBe(`${headerHeight}px`);
      expect(root.getAttribute("data-look-banded")).toBe(String(banded));
      expect(root.getAttribute("data-look-lines")).toBe(lines);
    }
    expect(api).toBe(first);
    expect(first.getSnapshot().viewport.rowHeight).toBe(24);
    expect(stats.requests).toBe(requests);
  });

  it("while controlled the setter returns validation/controlled-option; released, the api drives it", async () => {
    const { adapter } = makeCountingAdapter();
    let api: GridApi<TestRow> | undefined;
    const onApi = (next: GridApi<TestRow>) => (api = next);
    const { container, rerender } = render(
      <Harness adapter={adapter} props={{ density: { rowHeight: 28 } }} onApi={onApi} />,
    );
    await act(async () => {
      await settleReal();
    });
    const density = densityOf(api!);
    const refused = density.setDensity({ rowHeight: 40 });
    expect(!refused.ok && refused.error.code).toBe("controlled-option");
    expect(!refused.ok && refused.error.kind).toBe("validation");
    expect(density.getDensity().rowHeight).toBe(28);
    expect(density.setLook({ banded: false }).ok).toBe(true); // look is not controlled

    rerender(<Harness adapter={adapter} props={{}} onApi={onApi} />);
    await act(async () => {
      await settleReal();
    });
    act(() => {
      expect(density.setDensity({ rowHeight: 40 }).ok).toBe(true);
    });
    expect(rootOf(container).style.getPropertyValue("--bmesh-row-height")).toBe("40px");
    expect(rootOf(container).getAttribute("data-look-banded")).toBe("false");
  });

  it("T-CP-38 without a density or look the theme keeps its own, and Root says which look that is", async () => {
    const { adapter } = makeCountingAdapter();
    const { container } = render(<Harness adapter={adapter} props={{}} onApi={() => undefined} />);
    await act(async () => {
      await settleReal();
    });
    expect(rootOf(container).style.getPropertyValue("--bmesh-row-height")).toBe("");
    // Stripes and all lines, which no rule of the themes takes away.
    expect(rootOf(container).getAttribute("data-look-banded")).toBe("true");
    expect(rootOf(container).getAttribute("data-look-lines")).toBe("all");
  });
});
