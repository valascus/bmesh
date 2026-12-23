// T-KB-28: keys that come faster than the grid draws. Every key goes on from where the last key went,
// also when that cell is not drawn yet; no key is lost, and none acts on another cell (§8.20).
import { expect, test, type Page } from "@playwright/test";

const KEY_CODES: Record<string, number> = {
  ArrowDown: 40,
  ArrowUp: 38,
  ArrowLeft: 37,
  ArrowRight: 39,
  Home: 36,
  End: 35,
  PageDown: 34,
  PageUp: 33,
  Enter: 13,
  Tab: 9,
  " ": 32,
  a: 65,
};
const times = (count: number, key: string): string[] => Array.from({ length: count }, () => key);

interface Case {
  readonly name: string;
  /** `^` = with Ctrl, `+` = with Shift. */
  readonly keys: readonly string[];
  /** `page`: the rows that Page Down moves by. */
  readonly want: (page: number) => string;
  /** What to read; without it the row and column of the focused cell. */
  readonly read?: "selection" | "range" | "open row" | "focus in grid" | "display index";
  /** ms that the server takes for a block. */
  readonly delay?: number;
  readonly from?: "header";
  /** 80 columns, more than are mounted at once. */
  readonly wide?: true;
  readonly grouped?: true;
}

const CASES: readonly Case[] = [
  { name: "inside the drawn rows", keys: times(3, "ArrowDown"), want: () => "3/account" },
  { name: "past the drawn rows", keys: times(45, "ArrowDown"), want: () => "45/account" },
  {
    name: "past the drawn rows and back",
    keys: [...times(60, "ArrowDown"), ...times(50, "ArrowUp")],
    want: () => "10/account",
  },
  {
    name: "past the loaded rows",
    keys: times(130, "ArrowDown"),
    want: () => "130/account",
    delay: 150,
  },
  {
    name: "Page Down, Page Up and arrows",
    keys: [...times(3, "PageDown"), "PageUp", "ArrowUp"],
    want: (page) => `${2 * page - 1}/account`,
  },
  {
    name: "Page Down into rows that load, Right and Down",
    keys: [...times(9, "PageDown"), "ArrowRight", "ArrowDown"],
    want: (page) => `${9 * page + 1}/amount`,
    delay: 150,
  },
  {
    name: "Ctrl+End, Up, Left",
    keys: ["^End", ...times(3, "ArrowUp"), "ArrowLeft"],
    want: () => "99996/status",
    delay: 100,
  },
  {
    name: "Ctrl+End at the end of the list, Down",
    keys: ["^End", "ArrowDown", "ArrowDown", "ArrowRight"],
    want: () => "99999/actions",
    delay: 100,
  },
  {
    name: "Ctrl+End, Ctrl+Home, Down",
    keys: ["^End", "^Home", "ArrowDown"],
    want: () => "1/id",
    delay: 100,
  },
  {
    name: "Ctrl+End from the header, Up",
    keys: ["^End", "ArrowUp"],
    want: () => "99998/actions",
    delay: 100,
    from: "header",
  },
  {
    name: "Right to columns that are not mounted",
    keys: [...times(60, "ArrowRight"), "ArrowDown"],
    want: () => "1/c60",
    wide: true,
  },
  {
    name: "End, Left, Down with columns that are not mounted",
    keys: ["End", "ArrowLeft", "ArrowLeft", "ArrowDown", "Home", "ArrowRight"],
    want: () => "1/c1",
    wide: true,
  },
  {
    name: "Right in the header to columns that are not mounted",
    keys: times(60, "ArrowRight"),
    want: () => "header/c60",
    wide: true,
    from: "header",
  },
  {
    name: "Right opens a group, Down into its rows that load",
    keys: ["ArrowRight", ...times(5, "ArrowDown")],
    want: () => "5",
    read: "display index",
    delay: 150,
    grouped: true,
  },
  {
    name: "Space on the row that the keys led to, and on the next",
    keys: [...times(2, "PageDown"), " ", "ArrowDown", " "],
    want: (page) => `${2 * page},${2 * page + 1}`,
    read: "selection",
    delay: 100,
  },
  {
    name: "Enter on the row that the keys led to",
    keys: [...times(2, "PageDown"), "ArrowDown", "Enter"],
    want: (page) => `${2 * page + 1}`,
    read: "open row",
    delay: 100,
  },
  {
    name: "Shift+Page Down and Shift+Down grow the range",
    keys: ["+PageDown", "+PageDown", "+ArrowDown"],
    want: (page) => `0-${2 * page + 1}`,
    read: "range",
    delay: 100,
  },
  {
    name: "Tab after Ctrl+End leaves the grid, and the grid does not take the focus back",
    keys: ["^End", "Tab"],
    want: () => "false",
    read: "focus in grid",
    delay: 100,
  },
];

const open = async (page: Page, setup: Omit<Case, "name" | "keys" | "want">): Promise<number> => {
  if (setup.wide) {
    await page.route("**/examples/fixtures.tsx*", async (route) => {
      const response = await route.fetch();
      const source = await response.text();
      const wide = `export const columns = Array.from({ length: 80 }, (_, i) => ({
        id: "c" + i, field: "account", type: "string", header: "C" + i, width: 120 }));`;
      const body = source.replace(/export const columns = [^;]+;/, wide);
      expect(body).not.toBe(source);
      await route.fulfill({ response, body });
    });
  }
  await page.goto("/?example=interactions");
  const first = setup.wide ? "c0" : "account";
  await page.locator('[data-bmesh-row-id="0"]').waitFor();
  const step = await page.evaluate(
    ({ delay, grouped }) => {
      const { gridApi, adapter } = window as unknown as {
        gridApi: {
          setGroupBy(clauses: { field: string }[]): void;
          getSnapshot(): { viewport: { containerHeight: number; rowHeight: number } };
        };
        adapter: Record<string, (...args: unknown[]) => Promise<unknown>>;
      };
      if (grouped) gridApi.setGroupBy([{ field: "status" }]);
      for (const name of ["getRows", "getGroupChildren"]) {
        const answer = adapter[name]!.bind(adapter);
        adapter[name] = async (...args) => {
          if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
          return answer(...args);
        };
      }
      const after = document.createElement("button");
      after.textContent = "after the grid";
      document.body.append(after);
      const root = document.querySelector("[data-bmesh-root]")!;
      document.addEventListener(
        "keydown",
        (event) => {
          if (!root.contains(event.target as Node)) document.body.dataset.strayKey = event.key;
        },
        true,
      );
      const { containerHeight, rowHeight } = gridApi.getSnapshot().viewport;
      return Math.max(1, Math.floor(containerHeight / rowHeight) - 2);
    },
    { delay: setup.delay ?? 0, grouped: setup.grouped === true },
  );
  const header = page.locator(`[role="columnheader"][data-bmesh-column-id="${first}"]`);
  if (setup.grouped) await page.locator('[data-bmesh-row-id^="group:"]').first().waitFor();
  await header.focus();
  if (setup.from !== "header") {
    await page.keyboard.press("ArrowDown");
    await page.waitForFunction(() =>
      document.activeElement?.closest('[data-bmesh-row-id="0"],[data-bmesh-row-id^="group:"]'),
    );
  }
  return step;
};

const read = (page: Page, what: Case["read"]): Promise<string> =>
  page.evaluate((what) => {
    const { gridApi, interactionHost } = window as unknown as {
      gridApi: {
        getSnapshot(): {
          selection: { include: Map<string, unknown> };
          cellRanges?: { anchor: { rowId: string }; focus: { rowId: string } }[];
        };
        _displayRows(): { indexOf(rowId: string): number | undefined };
      };
      interactionHost: { getOpenRow(): string | undefined };
    };
    const element = document.activeElement!;
    const rowId = element.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
    const { selection, cellRanges } = gridApi.getSnapshot();
    if (what === "selection") return [...selection.include.keys()].join();
    if (what === "range")
      return cellRanges?.map((r) => `${r.anchor.rowId}-${r.focus.rowId}`)[0] ?? "";
    if (what === "open row") return String(interactionHost.getOpenRow());
    if (what === "focus in grid") return String(element.closest("[data-bmesh-root]") !== null);
    if (what === "display index") return String(gridApi._displayRows().indexOf(rowId ?? ""));
    const row = rowId ?? (element.getAttribute("role") === "columnheader" ? "header" : "none");
    return `${row}/${element.getAttribute("data-bmesh-column-id")}`;
  }, what);

/** All keys are on their way before the first one is handled; `gaps`: up to that many ms between them. */
const sendKeys = async (page: Page, keys: readonly string[], gaps: number): Promise<void> => {
  const client = await page.context().newCDPSession(page);
  const sent: Promise<unknown>[] = [];
  for (const [i, name] of keys.entries()) {
    const modifiers = name.startsWith("^") ? 2 : name.startsWith("+") ? 8 : 0;
    const key = modifiers === 0 ? name : name.slice(1);
    const event = { key, windowsVirtualKeyCode: KEY_CODES[key]!, modifiers };
    sent.push(
      client.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event }),
      client.send("Input.dispatchKeyEvent", { type: "keyUp", ...event }),
    );
    // Spread over the frames, the same way in every run.
    if (gaps > 0) await new Promise((resolve) => setTimeout(resolve, (i * 7) % gaps));
  }
  await Promise.all(sent);
};

const keepBusy = (page: Page, ms: number): Promise<void> =>
  page.evaluate((ms) => {
    const spin = (): void => {
      const end = performance.now() + ms;
      while (performance.now() < end);
      setTimeout(spin, 4);
    };
    spin();
  }, ms);

for (const { name, keys, want, ...setup } of CASES) {
  for (const load of ["all keys at once, main thread busy", "keys between the frames, slow CPU"]) {
    test(`T-KB-28 ${name} (${load})`, async ({ page }) => {
      const step = await open(page, setup);
      const isBusy = load.startsWith("all");
      if (isBusy) await keepBusy(page, 40);
      else {
        const client = await page.context().newCDPSession(page);
        await client.send("Emulation.setCPUThrottlingRate", { rate: 6 });
      }
      await sendKeys(page, keys, isBusy ? 0 : 24);
      await expect.poll(() => read(page, setup.read), { timeout: 10_000 }).toBe(want(step));
      // It stays there: no late frame takes the focus or the selection elsewhere.
      await page.waitForTimeout(300);
      expect(await read(page, setup.read)).toBe(want(step));
      expect(await page.evaluate(() => document.body.dataset.strayKey)).toBeUndefined();
    });
  }
}

// A commit moves the focused row when it leaves the drawn rows; the browser then drops its focus.
test("T-KB-28 a focused row that is moved or removed keeps the focus in the grid, and Tab does not", async ({
  page,
}) => {
  await open(page, {});
  /** Takes the row out of the document, and back in or not. Where the focus is before the next task. */
  const takeOut = (putBack: boolean): Promise<string> =>
    page.evaluate(async (putBack) => {
      const row = document.querySelector('[data-bmesh-row-id="0"]')!.parentElement!;
      const parent = row.parentElement!;
      const { nextSibling } = row;
      row.remove();
      if (putBack) parent.insertBefore(row, nextSibling);
      await Promise.resolve();
      const at = document.activeElement!;
      const place = at.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
      if (!putBack) parent.insertBefore(row, nextSibling); // React still owns it
      return place ?? (at.closest("[data-bmesh-root]") === null ? "outside" : "grid");
    }, putBack);
  expect(await takeOut(true)).toBe("0");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  expect(await read(page, undefined)).toBe("0/account");
  expect(await takeOut(false)).toBe("grid");
  await page.locator('[data-bmesh-row-id="0"] [data-bmesh-column-id="account"]').click();
  await page.getByRole("button", { name: "after the grid" }).focus();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  expect(await takeOut(false)).toBe("outside");
});

// In the `firefox` project (playwright.config.ts).
test("T-KB-28 keys faster than the grid draws in Firefox", async ({ page, browserName }) => {
  test.skip(browserName !== "firefox", "runs in the firefox project");
  // Slow enough that every key comes while the last rows still load.
  await open(page, { delay: 600 });
  await keepBusy(page, 40);
  const { keyboard } = page;
  const sent = [keyboard.down("Control"), keyboard.press("End"), keyboard.up("Control")];
  for (const key of ["ArrowUp", "ArrowUp", "ArrowLeft", "ArrowUp", "Space"]) {
    sent.push(keyboard.press(key));
  }
  await Promise.all(sent);
  await expect.poll(() => read(page, "selection"), { timeout: 10_000 }).toBe("99996");
  expect(await read(page, undefined)).toBe("99996/status");
  expect(await page.evaluate(() => document.body.dataset.strayKey)).toBeUndefined();
});
