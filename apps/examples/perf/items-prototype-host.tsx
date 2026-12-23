/**
 * Perf page for the variant `items-prototype-4500` (master plan §10.1): the reference page "Items" with
 * its 4,532 rows and every option of the grid on, over a server that answers at once or after 120 ms.
 * `perf/browser/items-prototype.perf.spec.ts` drives `window.__perfItems` and traces it with CDP.
 */
import { createRoot, type Root } from "react-dom/client";
import { ItemsWorkbenchExample } from "../src/examples/items-workbench";
import { createItemsServer, type ItemsServer } from "../src/examples/items-workbench/server";
import { nextPaint } from "./driver";

const pane = (): HTMLElement => document.querySelector<HTMLElement>("[data-pane]")!;
const viewport = (): HTMLElement => pane().querySelector<HTMLElement>(".bmesh-viewport")!;
const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>("[data-pane] .bmesh-row[data-bmesh-row-id]"),
];
const frame = (): Promise<unknown> =>
  new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });

/**
 * What the server answered before, by its question: the data is the same in every run. A server does not
 * sort 4,532 rows or sum a selection on the thread of the page, and here that was 25 ms of a mount and
 * 14 ms of a select-all (at 4x). So a question that was asked before is answered from here.
 */
const answers = new Map<string, unknown>();
const ASKED = ["getRows", "summariseSelection", "countSelection"] as const;
const withAnswers = (server: ItemsServer): ItemsServer => {
  const adapters = Object.entries(server.adapters).map(([pane, adapter]) => {
    const own: Record<string, unknown> = { ...adapter };
    for (const name of ASKED) {
      const ask = own[name] as (request: object, ctx?: unknown) => Promise<unknown>;
      own[name] = async (request: { signal?: unknown }, ctx?: unknown) => {
        const key = JSON.stringify([pane, name, { ...request, signal: undefined }]);
        const known = answers.get(key);
        if (known !== undefined) return known;
        const answer = (await ask(request, ctx)) as { ok: boolean };
        if (answer.ok) answers.set(key, answer);
        return answer;
      };
    }
    return [pane, own];
  });
  return { ...server, adapters: Object.fromEntries(adapters) as ItemsServer["adapters"] };
};

let root: Root | undefined;

const api = {
  /**
   * The page from `root.render` to its first rows: to the task that commits them, and to their paint.
   * Making the fixtures is the work of the server, and done before `onStart`.
   */
  async mount(
    latencyMs: number,
    onStart?: () => void,
  ): Promise<{ commitMs: number; paintMs: number }> {
    root?.unmount();
    root = undefined;
    localStorage.clear();
    const made = createItemsServer({ latencyMs });
    // With a latency each answer has to take its time.
    const server = latencyMs > 0 ? made : withAnswers(made);
    await nextPaint();
    onStart?.();
    const start = performance.now();
    root = createRoot(document.getElementById("root")!);
    root.render(<ItemsWorkbenchExample server={server} />);
    const commitMs = await new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => {
        if (rows().length === 0) return;
        observer.disconnect();
        resolve(performance.now() - start);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    return { commitMs, paintMs: (await nextPaint()) - start };
  },
  async unmount(): Promise<void> {
    root?.unmount();
    root = undefined;
    await nextPaint();
  },
  shownRows: (): number => rows().length,
  /** Header, body and footer of the grid; not the chrome of the page. */
  domNodes: (): number => pane().querySelectorAll('[role="treegrid"] *').length + 1,
  /** One step per frame (absolute writes, no layout read). */
  async scrollRun(axis: "x" | "y", steps: number, delta: number): Promise<void> {
    const element = viewport();
    let offset = axis === "y" ? element.scrollTop : element.scrollLeft;
    await nextPaint();
    for (let i = 0; i < steps; i += 1) {
      offset += delta;
      if (axis === "y") element.scrollTop = offset;
      else element.scrollLeft = offset;
      await frame();
    }
    await nextPaint();
  },
  /** Ticks or unticks the third row on the screen, or all rows; ends when the bulk bar was painted. */
  async select(what: "row" | "all"): Promise<void> {
    const target =
      what === "all"
        ? pane().querySelector<HTMLElement>('[role="columnheader"]')!
        : rows()[2]!.querySelector<HTMLElement>('[role="gridcell"]')!;
    target.click();
    await nextPaint();
    await nextPaint();
  },
};

export type ItemsPerfApi = typeof api;
(window as unknown as { __perfItems: ItemsPerfApi }).__perfItems = api;
