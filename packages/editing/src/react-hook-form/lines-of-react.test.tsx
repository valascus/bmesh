// @vitest-environment happy-dom
/** `linesOf` as an app has it: `useForm` and a grid that comes and goes, in StrictMode. */
import { act, cleanup, render } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { useForm, type UseFormReturn } from "react-hook-form";
import type { ColumnDef } from "@bmesh/core";
import { BMesh, useGridApi } from "@bmesh/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectRows, type RowSession } from "..";
import { RowEditing, useRowEditing } from "../react";
import { linesOf } from ".";

interface Item {
  readonly id: string;
  readonly amount: string | null;
}
interface ItemsForm {
  lines: Item[];
}
const columns: readonly ColumnDef<Item>[] = [
  { id: "amount", field: "amount", type: "number", header: "Amount", editable: true },
];

beforeEach(() => void vi.stubGlobal("CSS", { escape: (value: string) => value }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const wait = (): Promise<void> =>
  act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));

it("a grid that goes leaves no listener on the form, and one that comes back shows the form", async () => {
  let form!: UseFormReturn<ItemsForm>;
  let session!: RowSession<Item>;
  let count = 0;
  /** The form, which counts its listeners. */
  const counting = (own: UseFormReturn<ItemsForm>): UseFormReturn<ItemsForm> => ({
    ...own,
    subscribe(options) {
      const off = own.subscribe(options);
      count += 1;
      return () => {
        count -= 1;
        off();
      };
    },
  });
  const Lines = ({ own }: { readonly own: UseFormReturn<ItemsForm> }) => {
    const [source] = useState(() =>
      linesOf(counting(own), { name: "lines", key: "id", fields: ["amount"] }),
    );
    const [rows] = useState(() => connectRows({ source, columns }));
    const api = useGridApi({ adapter: rows.adapter, getRowId: rows.getRowId });
    session = useRowEditing({ api, rows });
    return <BMesh api={api} aria-label="Lines" overlay={<RowEditing session={session} />} />;
  };
  const App = ({ isShown }: { readonly isShown: boolean }) => {
    form = useForm<ItemsForm>({ defaultValues: { lines: [{ id: "a", amount: "1" }] } });
    return isShown ? <Lines own={form} /> : null;
  };
  const show = async (isShown: boolean): Promise<void> => {
    view.rerender(<StrictMode children={<App isShown={isShown} />} />);
    await wait();
  };
  const view = render(<StrictMode children={<App isShown />} />);
  await wait();
  expect(count).toBe(1); // of the four that StrictMode made or mounted
  act(() => {
    session.openRow("a");
    session.setText("a", "amount", "2");
  });
  expect(form.getValues("lines.0.amount")).toBe("2");

  await show(false);
  expect(count).toBe(0);
  act(() => form.setValue("lines", [{ id: "b", amount: "3" }]));
  await show(true);
  expect(count).toBe(1);
  expect(session.source.getRowIds()).toEqual(["b"]);
  act(() => form.setValue("lines.0.amount", "4"));
  expect(session.source.getRow("b").amount).toBe("4");
  view.unmount();
  await wait();
  expect(count).toBe(0);
});
