// @vitest-environment happy-dom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  makeCountingAdapter,
  settleReal,
  testGetRowId,
  type TestRow,
} from "../hooks/test-adapters";
import { useGridApi } from "../hooks/use-grid-api";
import type { Density, LookOptions } from "../index";
import { BMesh } from "./bmesh";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

afterEach(() => cleanup());

const density: Density = { rowHeight: 40 };
const look: Partial<LookOptions> = { banded: true };
const rootOf = (container: HTMLElement) => container.querySelector<HTMLElement>(".bmesh-root")!;

describe("className and style of <BMesh>", () => {
  it("join what the root has, in the inline form and with an api", async () => {
    const { adapter } = makeCountingAdapter();
    const inline = (props: { className?: string; style?: { height?: number; color?: string } }) => (
      <BMesh<TestRow>
        adapter={adapter}
        getRowId={testGetRowId}
        aria-label="Rows"
        density={density}
        look={look}
        {...props}
      />
    );
    const view = render(inline({ className: "mine", style: { height: 400, color: "red" } }));
    await act(async () => settleReal());
    const root = rootOf(view.container);
    expect(root.className).toBe("bmesh-root mine");
    expect(root.style.height).toBe("400px");
    expect(root.style.getPropertyValue("--bmesh-row-height")).toBe("40px");
    expect(root.dataset.lookBanded).toBe("true");
    view.rerender(inline({ style: { height: 300 } }));
    expect(root.className).toBe("bmesh-root");
    expect(root.style.height).toBe("300px");
    expect(root.style.color).toBe("");
    expect(root.style.getPropertyValue("--bmesh-row-height")).toBe("40px");

    const Probe = () => {
      const api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId });
      return (
        <BMesh<TestRow> api={api} aria-label="Rows" className="theirs" style={{ height: 200 }} />
      );
    };
    const controlled = render(<Probe />);
    await act(async () => settleReal());
    expect(rootOf(controlled.container).className).toBe("bmesh-root theirs");
    expect(rootOf(controlled.container).style.height).toBe("200px");
  });

  it("<BMesh.Root> takes style as it takes className", async () => {
    const { adapter } = makeCountingAdapter();
    const Probe = () => {
      const api = useGridApi<TestRow>({ adapter, getRowId: testGetRowId });
      return (
        <BMesh.Root api={api} style={{ height: 100 }}>
          {null}
        </BMesh.Root>
      );
    };
    const view = render(<Probe />);
    await act(async () => settleReal());
    expect(rootOf(view.container).style.height).toBe("100px");
  });
});
