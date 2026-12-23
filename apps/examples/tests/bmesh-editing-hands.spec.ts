/** Cell mode under real hands: fast keys, the last column, a scroll, an IME, a paste, right to left. */
import { expect, test, type Locator, type Page } from "@playwright/test";

const cell = (page: Page, row: number, column: string): Locator =>
  page.locator(
    `[data-bmesh-row-id="PAY-${String(row).padStart(4, "0")}"] [data-bmesh-column-id="${column}"]`,
  );
const editor = (page: Page): Locator => page.locator(".bmesh-edit-host .bmesh-edit-input");
const host = (page: Page): Locator => page.locator(".bmesh-edit-host");
const said = (page: Page): Locator => page.locator(".bmesh-edit-status");
const answerAfter = async (page: Page, seconds: string): Promise<void> => {
  await page.getByLabel("Server answers after").selectOption({ label: seconds });
};
const load = async (page: Page): Promise<void> => {
  await page.goto("/?example=editing");
  await expect(cell(page, 1, "amount")).toHaveText("£0.00");
};

test("T-ED-04 type fast, Enter, and on to the next row at once: every value on its own row", async ({
  page,
}) => {
  await load(page);
  await answerAfter(page, "0.3 s");
  await cell(page, 5, "amount").click();
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press("F2");
    await page.keyboard.type(`${i + 1}11`);
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
  }
  for (let i = 0; i < 6; i += 1) {
    await expect(cell(page, 5 + i, "amount")).toHaveText(`£${i + 1}11.00`);
    await expect(cell(page, 5 + i, "version")).toHaveText("2");
  }
  await expect(page.locator("[data-bmesh-edit]")).toHaveCount(0);
});

test("T-ED-13 the same cell three times, each before the last answer: the newest value stays", async ({
  page,
}) => {
  await load(page);
  await answerAfter(page, "0.3 s");
  await cell(page, 2, "amount").click();
  for (const value of ["1", "22", "333"]) {
    await page.keyboard.press("F2");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(value);
    await page.keyboard.press("Enter");
  }
  await expect(cell(page, 2, "amount")).toHaveText("£333.00");
  await expect(cell(page, 2, "amount")).not.toHaveAttribute("aria-busy", /.*/);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(cell(page, 2, "amount")).toHaveText("£333.00");
});

test("T-ED-04 Tab through a row with a custom editor in the last column, and on to the next row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 620, height: 600 });
  await load(page);
  await answerAfter(page, "0.3 s");
  await cell(page, 1, "status").dblclick();
  await page.keyboard.press("Tab");
  await expect(host(page).getByRole("radiogroup")).toBeFocused();
  await expect(host(page).getByRole("radiogroup")).toBeInViewport({ ratio: 0.9 });
  await page.keyboard.press("3");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(editor(page)).toHaveAccessibleName("Amount of PAY-0002");
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toBeInViewport({ ratio: 0.9 });
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(host(page).getByRole("radiogroup")).toBeFocused();
  await expect(host(page).getByRole("radio", { name: "3" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(cell(page, 1, "priority")).toBeFocused();
  await expect(cell(page, 1, "priority")).toHaveText("3");
});

test("T-ED-04 many arrow keys without a pause, then F2: the editor is on the row that they led to", async ({
  page,
}) => {
  await load(page);
  await cell(page, 1, "priority").click();
  for (let row = 1; row < 45; row += 1) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("F2");
  await expect(host(page).getByRole("radiogroup")).toHaveAccessibleName("Priority of PAY-0045");
});

test("T-ED-04 Tab over the edge of the window, without a pause: no key is lost", async ({
  page,
}) => {
  await load(page);
  await answerAfter(page, "0 s");
  await cell(page, 1, "status").dblclick();
  // 5 editable columns; every seventh row is locked: 187 steps lead to the payee of row 45.
  const seen: string[] = [];
  for (let i = 0; i < 187; i += 1) {
    await page.keyboard.press("Tab");
    seen.push(
      await page.evaluate(() => {
        const at = document.activeElement;
        const label = at?.closest(".bmesh-edit-host")?.querySelector("[aria-label]");
        return (
          label?.getAttribute("aria-label") ??
          `<${at?.tagName} ${at?.className} ${at?.getAttribute("data-bmesh-column-id")} ${at?.textContent?.slice(0, 20)}>`
        );
      }),
    );
  }
  const odd = seen.findIndex((label) => label.startsWith("<"));
  expect(odd, `${odd}: ${seen.slice(Math.max(0, odd - 3), odd + 4).join(" | ")}`).toBe(-1);
  expect(seen.at(-1)).toBe("Payee of PAY-0045");
  await expect(host(page)).toBeInViewport({ ratio: 0.9 });
});

for (const [pause, slower] of [
  [0, 1],
  [40, 1],
  [40, 6],
] as const) {
  test(`T-ED-04 a column filled in with Tab, ${pause} ms between keys, page ${slower} times slower: every amount is the one that was typed`, async ({
    page,
    browserName,
  }) => {
    test.setTimeout(90_000);
    test.skip(slower > 1 && browserName !== "chromium", "only Chromium can be slowed down");
    await load(page);
    await answerAfter(page, "0 s");
    if (slower > 1) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: slower });
    }
    await cell(page, 1, "amount").dblclick();
    const press = async (key: string): Promise<void> => {
      await page.keyboard.press(key);
      if (pause > 0) await page.waitForTimeout(pause);
    };
    const rows = Array.from({ length: 45 }, (_, i) => i + 1).filter((row) => (row - 1) % 7 !== 3);
    for (const row of rows) {
      for (const key of String(5000 + row)) await press(key);
      for (let i = 0; i < 5; i += 1) await press("Tab"); // the amount of the next row
    }
    await page.waitForTimeout(500);
    const saved = await page.evaluate(
      (ids) =>
        ids.map((id) =>
          (
            window as unknown as {
              gridApi: { getRow(id: string): { amount: string; version: number } | undefined };
            }
          ).gridApi.getRow(id),
        ),
      rows.map((row) => `PAY-${String(row).padStart(4, "0")}`),
    );
    const wrong = rows.flatMap((row, i) =>
      saved[i]?.amount === String(5000 + row)
        ? []
        : [`${row}: ${saved[i]?.amount} v${saved[i]?.version}`],
    );
    expect(wrong.join(", ")).toBe("");
  });
}

test("T-ED-07 the row is scrolled away under its editor, and another cell is clicked: nothing is sent", async ({
  page,
}) => {
  await load(page);
  await answerAfter(page, "0 s");
  await cell(page, 3, "amount").dblclick();
  await page.keyboard.type("987");
  const viewport = page.locator(".bmesh-viewport");
  await viewport.evaluate((element) => (element.scrollTop = 6_000));
  await expect(cell(page, 200, "payee")).toBeVisible();
  await cell(page, 200, "payee").click();
  const state = await page.locator(".bmesh-root").evaluate((root) => ({
    notice: root.querySelector(".bmesh-edit-notice")?.textContent ?? "none",
    editors: root.querySelectorAll(".bmesh-edit-host").length,
    active: document.activeElement
      ?.closest("[data-bmesh-row-id]")
      ?.getAttribute("data-bmesh-row-id"),
    mounted: root.querySelectorAll('[data-bmesh-row-id="PAY-0003"]').length,
  }));
  await viewport.evaluate((element) => (element.scrollTop = 0));
  await expect(cell(page, 3, "amount")).toBeInViewport();
  await expect(cell(page, 3, "amount"), JSON.stringify(state)).not.toHaveAttribute(
    "aria-busy",
    /./,
  );
  await expect(cell(page, 3, "amount")).toHaveAttribute("data-bmesh-edit", "draft");
  await expect(cell(page, 3, "version")).toHaveText("1");
});

test("T-ED-06 an IME: Enter ends the composition, the next one saves; a click during one saves its text", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "only Chromium can be told to compose");
  await load(page);
  await answerAfter(page, "0 s");
  const cdp = await page.context().newCDPSession(page);
  const compose = (text: string): Promise<unknown> =>
    cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await cell(page, 1, "payee").dblclick();
  await page.keyboard.press("ControlOrMeta+a");
  await compose("に");
  await compose("にほん");
  await cdp.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 229,
  });
  await expect(editor(page)).toBeFocused();
  await cdp.send("Input.insertText", { text: "日本" });
  await expect(editor(page)).toHaveValue("日本");
  await expect(cell(page, 1, "version")).toHaveText("1");
  await page.keyboard.press("Enter");
  await expect(cell(page, 1, "payee")).toHaveText("日本");
  await expect(cell(page, 1, "version")).toHaveText("2");

  await cell(page, 2, "payee").dblclick();
  await page.keyboard.press("ControlOrMeta+a");
  await compose("東京");
  await cell(page, 5, "id").click();
  await expect(cell(page, 2, "payee")).toHaveText("東京");
  await expect(cell(page, 2, "version")).toHaveText("2");
});

/** Scrolls as a wheel does: each step leaves rows of the last one in the window. */
const scrollBy = async (page: Page, steps: readonly number[]): Promise<void> => {
  for (const step of steps) {
    await page.locator(".bmesh-viewport").evaluate(async (element, by) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      element.scrollTop += by;
      await frame();
      await frame();
    }, step);
  }
};
const times = (count: number, step: number): number[] => Array.from({ length: count }, () => step);

test("T-ED-07 an IME: the composition goes on when its row is scrolled out of sight and back", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "only Chromium can be told to compose");
  await load(page);
  const cdp = await page.context().newCDPSession(page);
  const compose = (text: string): Promise<unknown> =>
    cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await cell(page, 2, "payee").dblclick();
  await page.keyboard.press("ControlOrMeta+a");
  await compose("に");
  await scrollBy(page, times(8, 200));
  await expect(cell(page, 2, "payee")).not.toBeInViewport();
  await compose("にほん");
  await scrollBy(page, times(8, -200));
  await cdp.send("Input.insertText", { text: "日本" });
  await expect(editor(page)).toHaveValue("日本");
});

test("T-ED-07 an IME: the composition goes on when a live change sends its row from above the window to below it", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "only Chromium can be told to compose");
  await page.route("**/examples/editing.tsx*", async (route) => {
    const response = await route.fetch();
    const text = await response.text();
    const body = text
      .replace(
        "const found = rows.filter(",
        "const found = (window.moved ? [rows[0], ...rows.slice(2, 401), rows[1], ...rows.slice(401)] : rows).filter(",
      )
      .replace(
        "getRows(query) {",
        "subscribe(observer) { window.observer = observer; return () => {}; }, getRows(query) {",
      );
    expect(body).toContain("window.moved");
    expect(body).toContain("window.observer");
    await route.fulfill({ response, body });
  });
  await load(page);
  const cdp = await page.context().newCDPSession(page);
  const compose = (text: string): Promise<unknown> =>
    cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await cell(page, 2, "payee").dblclick();
  await page.keyboard.press("ControlOrMeta+a");
  await compose("に");
  await scrollBy(page, times(20, 200));
  const at = (): Promise<number> =>
    page
      .locator('[data-bmesh-row-id="PAY-0002"]')
      .evaluate((row) =>
        Number(row.closest("[aria-rowindex]")?.getAttribute("aria-rowindex") ?? Number.NaN),
      );
  expect(await at()).toBeLessThan(10);
  await page.evaluate(() => {
    Object.assign(window, { moved: true });
    (
      window as unknown as { observer: { onPatches(patches: readonly unknown[]): void } }
    ).observer.onPatches([{ kind: "row-move", rowId: "PAY-0002", fromIndex: 1, toIndex: 400 }]);
  });
  await expect.poll(at).toBeGreaterThan(300);
  await compose("にほん");
  await cdp.send("Input.insertText", { text: "日本" });
  await expect(editor(page)).toHaveValue("日本");
});

test("T-ED-07 a list of options stays open when its row is scrolled out of sight and back", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "only Chromium tells that a list is open");
  await load(page);
  await cell(page, 2, "status").dblclick();
  const list = host(page).locator("select");
  await list.evaluate((element) => (element as HTMLSelectElement).showPicker());
  const isOpen = (): Promise<boolean> => list.evaluate((element) => element.matches(":open"));
  expect(await isOpen()).toBe(true);
  await scrollBy(page, times(8, 200));
  await expect(cell(page, 2, "status")).not.toBeInViewport();
  expect(await isOpen()).toBe(true);
  await scrollBy(page, times(8, -200));
  expect(await isOpen()).toBe(true);
});

test("T-ED-07 the row of an editor never moves in the document: out above, out below, across, and back", async ({
  page,
}) => {
  await load(page);
  const viewport = page.locator(".bmesh-viewport");
  await scrollBy(page, times(20, 200));
  const rowId = await viewport.evaluate((element) => {
    const { top, height } = element.getBoundingClientRect();
    const rows = [...element.querySelectorAll<HTMLElement>("[data-bmesh-row-id]")];
    return rows.find((row) => row.getBoundingClientRect().top > top + height / 2)!.dataset[
      "bmeshRowId"
    ]!;
  });
  const row = Number(rowId.slice(4));
  await cell(page, row, "payee").dblclick();
  await expect(editor(page)).toBeFocused();
  await page.evaluate((id) => {
    const seen = { blurs: 0, moves: 0 };
    Object.assign(window, { seen });
    document.addEventListener("focusout", () => (seen.blurs += 1), true);
    const element = document.querySelector(`[data-bmesh-row-id="${id}"]`)!;
    new MutationObserver((records) => {
      for (const { removedNodes } of records) {
        for (const node of removedNodes) if (node.contains(element)) seen.moves += 1;
      }
    }).observe(document.body, { childList: true, subtree: true });
  }, rowId);
  /** Every row in the document stands where the order of the list says (what a screen reader reads). */
  const outOfPlace = (): Promise<number> =>
    viewport.evaluate((element) => {
      const at = [...element.querySelectorAll("[aria-rowindex][data-bmesh-row-id]")].map((each) =>
        Number(each.getAttribute("aria-rowindex")),
      );
      return at.filter((index, i) => i > 0 && index <= at[i - 1]!).length;
    });
  for (const steps of [
    times(8, 200), // out above the window
    times(16, -200), // back, and out below it
    times(8, 200),
    [2_000, -4_000, 4_000, -2_000], // from above to below in one jump, and back
  ]) {
    await scrollBy(page, steps);
    expect(await outOfPlace()).toBe(0);
    const seen = await page.evaluate(() => (window as unknown as { seen: unknown }).seen);
    expect(seen).toEqual({ blurs: 0, moves: 0 });
  }
  await expect(editor(page)).toBeFocused();
});

test("T-ED-10 cut and paste between editors: the text of the editor, not the cells of the grid", async ({
  page,
}) => {
  await load(page);
  await answerAfter(page, "0 s");
  await cell(page, 2, "amount").dblclick();
  await page.keyboard.type("1,234.50");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");
  await page.keyboard.press("Escape");
  await cell(page, 5, "amount").dblclick();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(editor(page)).toHaveValue("1,234.50");
  await page.keyboard.press("Enter");
  await expect(cell(page, 5, "amount")).toHaveText("£1,234.50");
  await expect(cell(page, 2, "amount")).toHaveText("£137.31");
  await expect(cell(page, 5, "version")).toHaveText("2");
});

test("T-ED-08 a cell copied in a spreadsheet, with its line end, goes into one cell", async ({
  page,
}) => {
  await load(page);
  await answerAfter(page, "0 s");
  for (const [column, text, shown] of [
    ["amount", "1,234.50\r\n", "£1,234.50"],
    ["payee", "Acme Ltd\r\n", "Acme Ltd"],
  ] as const) {
    await cell(page, 5, column).dblclick();
    await page.keyboard.press("ControlOrMeta+a");
    await editor(page).evaluate((element, value) => {
      // What a browser does with a paste, after its event.
      const data = new DataTransfer();
      data.setData("text/plain", value);
      const event = new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      });
      if (element.dispatchEvent(event)) document.execCommand("insertText", false, value);
    }, text);
    await page.keyboard.press("Enter");
    await expect(cell(page, 5, column)).toHaveText(shown);
  }
  await expect(cell(page, 5, "version")).toHaveText("3");
});

test("T-ED-06 right to left: Tab to the last column and back, the editor is on its cell and on screen", async ({
  page,
}) => {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.dir = "rtl";
    });
  });
  await page.setViewportSize({ width: 620, height: 600 });
  await load(page);
  await answerAfter(page, "0 s");
  await cell(page, 1, "payee").dblclick();
  for (const column of ["amount", "due", "status", "priority"]) {
    await page.keyboard.press("Tab");
    await expect(host(page)).toBeInViewport({ ratio: 0.9 });
    const [box, around] = [
      await host(page).boundingBox(),
      await cell(page, 1, column).boundingBox(),
    ];
    expect(Math.abs(box!.x - around!.x)).toBeLessThan(4);
  }
  await page.keyboard.press("1");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("42");
  await page.keyboard.press("Enter");
  await expect(cell(page, 2, "amount")).toHaveText("£42.00");
  await expect(cell(page, 2, "amount")).toBeInViewport({ ratio: 0.9 });
});

test("T-ED-14 the same words twice are two announcements", async ({ page }) => {
  await load(page);
  await answerAfter(page, "0 s");
  await said(page).evaluate((region) => {
    const log = ((window as unknown as { log: string[] }).log = []) as string[];
    new MutationObserver(() => log.push(region.textContent ?? "")).observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  for (const row of [1, 2]) {
    await cell(page, row, "amount").dblclick();
    await page.keyboard.type("x");
    await cell(page, 8, "id").click(); // invalid: said on the way out
  }
  const log = await page.evaluate(() => (window as unknown as { log: string[] }).log);
  expect(new Set(log.slice(-2)).size, log.join("|")).toBe(2);
});

test("T-ED-07 opening an editor on a cell that is on screen does not scroll", async ({ page }) => {
  await load(page);
  const viewport = page.locator(".bmesh-viewport");
  await viewport.evaluate((element) => (element.scrollTop = 1_003));
  const middle = await viewport.evaluate(async (element) => {
    const box = element.getBoundingClientRect();
    for (;;) {
      const at = document.elementFromPoint(box.left + 60, box.top + box.height / 2);
      const id = at?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id");
      if (id) return id; // drawn
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
  await page.locator(`[data-bmesh-row-id="${middle}"] [data-bmesh-column-id="payee"]`).dblclick();
  await expect(editor(page)).toBeFocused();
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(1_003);
});
