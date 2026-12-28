/** A row rule that the page writes inline is a new function on each render: it publishes nothing by itself, and still follows what it reads. */
import { act, cleanup, render } from "@testing-library/react";
import { InMemoryAdapter } from "@bmesh/core";
import { afterEach, expect, it } from "vitest";
import { useState } from "react";
import { BMesh } from "../components/bmesh";
import { useGridApi } from "./use-grid-api";
afterEach(cleanup);
type R = { id: string; n: number };
const adapter = () =>
  new InMemoryAdapter<R>({
    rows: [
      { id: "a", n: 1 },
      { id: "b", n: 2 },
    ],
    columns: [{ id: "n", field: "n", type: "number" }],
    getRowId: (r) => r.id,
  });
const wait = (ms = 60) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
for (const form of ["rowClassName", "rowClassRules", "rowStyle"] as const)
  it(`an inline ${form} that reads the state of the page follows it`, async () => {
    let setActive!: (id: string) => void;
    const Page = () => {
      const [a] = useState(adapter);
      const [active, set] = useState("a");
      setActive = set;
      const rule =
        form === "rowClassName"
          ? { rowClassName: (row: R) => (row.id === active ? "is-active" : "") }
          : form === "rowClassRules"
            ? { rowClassRules: { "is-active": (row: R) => row.id === active } }
            : { rowStyle: (row: R) => (row.id === active ? { color: "rgb(1, 2, 3)" } : {}) };
      const api = useGridApi<R>({
        adapter: a,
        getRowId,
        deferUntilSized: false,
        initialViewport: { height: 200, width: 400 },
        ...rule,
      } as never);
      return <BMesh api={api} aria-label="x" />;
    };
    const { container } = render(<Page />);
    await wait(150);
    const marked = () =>
      [...container.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")]
        .filter((e) => e.classList.contains("is-active") || e.style.color === "rgb(1, 2, 3)")
        .map((e) => e.dataset.bmeshRowId);
    expect(new Set(marked())).toEqual(new Set(["a"]));
    act(() => setActive("b"));
    await wait();
    expect(new Set(marked())).toEqual(new Set(["b"]));
  });
const getRowId = (r: R) => r.id;
