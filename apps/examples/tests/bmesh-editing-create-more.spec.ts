/** Creating items in a real browser (`?example=create-items`): scrolling, focus, right to left, colours. */
import { expect, test, type Locator, type Page } from "@playwright/test";

const drafts = (page: Page): Locator => page.locator("[data-bmesh-draft-id]");
const field = (page: Page, row: number, column: string): Locator =>
  drafts(page).nth(row).locator(`[data-bmesh-draft-field="${column}"]`);
const rows = (page: Page): Locator => page.locator("[data-bmesh-row-id]");
const button = (page: Page, name: string): Locator =>
  page.getByRole("button", { name, exact: true });
const focused = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const { activeElement: active } = document;
    const draft = active?.closest("[data-bmesh-draft-id]");
    if (draft) return `draft ${active!.getAttribute("data-bmesh-draft-field")}`;
    return (
      active?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") ?? active!.tagName
    );
  });
const lined = async (page: Page, column: string, header: string): Promise<number> => {
  const [a, b] = await Promise.all([
    field(page, 0, column).boundingBox(),
    page.getByRole("columnheader", { name: header }).boundingBox(),
  ]);
  return Math.abs(a!.x - b!.x);
};

test.beforeEach(async ({ page }) => {
  await page.goto("/?example=create-items");
  await expect(rows(page).first()).toBeVisible();
});

test("T-CR-24 a removed item leaves the list where the user was", async ({ page }) => {
  await button(page, "New item").click();
  await page.keyboard.type("Acme");
  await page.keyboard.press("Control+Enter");
  await expect(drafts(page)).toHaveCount(0);
  const list = page.locator(".bmesh-viewport");
  await list.evaluate((element) => (element.scrollTop = 6000));
  await page.waitForTimeout(500);
  const box = (await list.boundingBox())!;
  await page.mouse.click(box.x + 200, box.y + box.height / 2); // a cell in the middle
  expect(await focused(page)).toMatch(/^INV-0[1-9]/);
  const at = await list.evaluate((element) => element.scrollTop);
  await button(page, "New item").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  await page.keyboard.press("Alt+Shift+Backspace");
  await expect(drafts(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  const now = await list.evaluate((element) => element.scrollTop);
  expect(Math.abs(now - at)).toBeLessThan(100);
});

test("T-CR-24 Escape after a click beside the fields keeps what was typed before it", async ({
  page,
}) => {
  await button(page, "New item").click();
  await field(page, 0, "note").click();
  await page.keyboard.type("first");
  await page.locator("h1, h2").first().click();
  await expect(field(page, 0, "note")).not.toBeFocused();
  await field(page, 0, "note").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" second");
  await page.keyboard.press("Escape");
  await expect(field(page, 0, "note")).toHaveValue("first");
});

test("T-CR-24 from right to left the fields stand under their headers, also when scrolled", async ({
  page,
}) => {
  await page.getByLabel("Direction").selectOption("rtl");
  await expect(page.locator(".bmesh-viewport")).toHaveCSS("direction", "rtl");
  await page.setViewportSize({ width: 700, height: 600 });
  await button(page, "New item").click();
  await expect.poll(() => lined(page, "payee", "Payee")).toBeLessThan(2);
  await page.locator(".bmesh-viewport").evaluate((list) => (list.scrollLeft = -260));
  await expect.poll(() => lined(page, "status", "Status")).toBeLessThan(2);
  await field(page, 0, "region").focus();
  await expect.poll(() => lined(page, "region", "Region")).toBeLessThan(2);
});

test("T-CR-24 a field that gets the focus is not under a pinned column", async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 600 });
  await button(page, "New item").click();
  await field(page, 0, "region").focus();
  for (const column of ["note", "status", "due", "amount", "payee"]) {
    await page.keyboard.press("Shift+Tab");
    await expect(field(page, 0, column)).toBeFocused();
    await page.waitForTimeout(100);
    const [box, pane] = await Promise.all([
      field(page, 0, column).boundingBox(),
      drafts(page).first().locator(".bmesh-pane-start").boundingBox(),
    ]);
    expect(box!.x, column).toBeGreaterThanOrEqual(pane!.x + pane!.width - 1);
  }
});

test("T-CR-24 nor from right to left", async ({ page }) => {
  await page.getByLabel("Direction").selectOption("rtl");
  await expect(page.locator(".bmesh-viewport")).toHaveCSS("direction", "rtl");
  await page.setViewportSize({ width: 520, height: 600 });
  await button(page, "New item").click();
  await field(page, 0, "region").focus();
  for (const column of ["note", "status", "due", "amount", "payee"]) {
    await page.keyboard.press("Shift+Tab");
    await expect(field(page, 0, column)).toBeFocused();
    await page.waitForTimeout(100);
    const [box, pane] = await Promise.all([
      field(page, 0, column).boundingBox(),
      drafts(page).first().locator(".bmesh-pane-start").boundingBox(),
    ]);
    expect(box!.x + box!.width, column).toBeLessThanOrEqual(pane!.x + 1);
  }
});

test("T-CR-24 forced colours show the focus and the error of a field", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await button(page, "New item").click();
  await field(page, 0, "amount").fill("many");
  await button(page, "Create").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  const [outline, mark] = await page.evaluate(() => [
    getComputedStyle(document.activeElement!).outlineStyle,
    getComputedStyle(document.querySelector(".bmesh-draft-error")!).backgroundColor,
  ]);
  expect(outline).toBe("solid");
  expect(mark).not.toBe("rgba(0, 0, 0, 0)");
});

test("T-CR-24 no key of the drafts reaches the grid, and the focus never falls to the page", async ({
  page,
}) => {
  await rows(page).nth(2).getByText("Supplier").click();
  await button(page, "New item").click();
  await button(page, "New item").click();
  const before = await rows(page).nth(2).getAttribute("aria-selected");
  for (const key of ["ArrowDown", "Home", "End", "PageDown", "Space", "Control+a", "Delete"]) {
    await page.keyboard.press(key);
    expect(await focused(page), key).toBe("draft payee");
  }
  expect(await rows(page).nth(2).getAttribute("aria-selected")).toBe(before);
  await page.keyboard.press("Alt+Shift+Backspace");
  expect(await focused(page)).toBe("draft payee");
  await page.keyboard.press("Alt+Shift+Backspace");
  await page.waitForTimeout(200);
  expect(await focused(page)).not.toBe("BODY");
});

test("T-CR-24 a create while the list is scrolled far down goes to the top, once", async ({
  page,
}) => {
  await page.locator(".bmesh-viewport").evaluate((list) => (list.scrollTop = 9000));
  await page.waitForTimeout(300);
  await button(page, "New item").click();
  await page.keyboard.type("Acme");
  await page.keyboard.press("Control+Enter");
  await expect(page.locator('[data-bmesh-row-id="INV-1001"]')).toBeInViewport();
  await expect(page.locator('[data-bmesh-row-id="INV-1001"]')).toHaveCount(1);
});

/** The two offsets from side to side, and whether the field with the focus is in sight. */
const across = (page: Page): Promise<{ list: number; band: number; isSeen: boolean }> =>
  page.evaluate(() => {
    const band = document.querySelector<HTMLElement>(".bmesh-drafts")!;
    const view = band.getBoundingClientRect();
    const box = document.activeElement!.getBoundingClientRect();
    return {
      list: document.querySelector(".bmesh-viewport")!.scrollLeft,
      band: band.scrollLeft,
      isSeen: box.left >= view.left - 1 && box.right <= view.right + 1,
    };
  });

for (const direction of ["ltr", "rtl"] as const) {
  for (const order of ["band first", "list first"] as const) {
    test(`T-CR-24 ${direction}, scrolls told late, ${order}: the field is in sight, then the user's scroll wins`, async ({
      page,
    }) => {
      if (direction === "rtl") {
        await page.getByLabel("Direction").selectOption("rtl");
        await expect(page.locator(".bmesh-viewport")).toHaveCSS("direction", "rtl");
      }
      await button(page, "New item").click();
      await page.setViewportSize({ width: 700, height: 600 });
      await expect(field(page, 0, "region")).toBeAttached();
      await page.evaluate(
        async ({ isBandFirst, sign }) => {
          const list = document.querySelector<HTMLElement>(".bmesh-viewport")!;
          const band = document.querySelector<HTMLElement>(".bmesh-drafts")!;
          const frames = async (): Promise<void> => {
            for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
          };
          await frames();
          const hold = (event: Event): void => {
            if (event.target === list || event.target === band) event.stopImmediatePropagation();
          };
          window.addEventListener("scroll", hold, true);
          list.scrollLeft = sign * 260;
          band.querySelector<HTMLElement>('[data-bmesh-draft-field="region"]')!.focus();
          await frames();
          window.removeEventListener("scroll", hold, true);
          for (const each of isBandFirst ? [band, list] : [list, band]) {
            each.dispatchEvent(new Event("scroll"));
          }
          await frames();
        },
        { isBandFirst: order === "band first", sign: direction === "rtl" ? -1 : 1 },
      );
      const late = await across(page);
      expect(late.isSeen).toBe(true);
      expect(Math.abs(late.list)).toBeGreaterThan(300);
      expect(Math.abs(late.list - late.band)).toBeLessThan(1);

      // The user scrolls back: the field with the focus does not hold the list.
      await page.locator(".bmesh-viewport [data-bmesh-row-id]").nth(2).hover();
      await page.mouse.wheel(direction === "rtl" ? 2000 : -2000, 0);
      await expect.poll(async () => Math.abs((await across(page)).list)).toBeLessThan(1);
      await expect.poll(async () => Math.abs((await across(page)).band)).toBeLessThan(1);
      await page.waitForTimeout(200);
      expect(await across(page)).toMatchObject({ isSeen: false });
      expect(Math.abs((await across(page)).list)).toBeLessThan(1);
    });
  }
}

test("T-CR-24 a scroll of the list that is running is not written to, and the items go along", async ({
  page,
}) => {
  await button(page, "New item").click();
  await page.setViewportSize({ width: 700, height: 600 });
  await expect(field(page, 0, "payee")).toBeFocused();
  const run = await page.evaluate(async () => {
    const list = document.querySelector<HTMLElement>(".bmesh-viewport")!;
    const offset = Object.getOwnPropertyDescriptor(Element.prototype, "scrollLeft")!;
    let writes = 0;
    Object.defineProperty(list, "scrollLeft", {
      configurable: true,
      get: () => offset.get!.call(list) as number,
      set(value: number) {
        writes += 1;
        offset.set!.call(list, value);
      },
    });
    const end = list.scrollWidth - list.clientWidth;
    let places = 0;
    list.addEventListener("scroll", () => (places += 1));
    list.scrollTo({ left: end, behavior: "smooth" });
    // The focus moves meanwhile, to a field that is in sight.
    document
      .querySelector<HTMLElement>('[data-bmesh-draft-field="payee"]')!
      .dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    const start = performance.now();
    while (list.scrollLeft < end - 1 && performance.now() - start < 5000) {
      await new Promise(requestAnimationFrame);
    }
    for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
    return { writes, places, short: end - list.scrollLeft };
  });
  expect(run.writes).toBe(0);
  expect(run.places).toBeGreaterThan(2);
  expect(run.short).toBeLessThan(1);
  const { list, band } = await across(page);
  expect(Math.abs(list - band)).toBeLessThan(1);
});

test("T-CR-24 the list keeps its place when items come and go without the focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 600 });
  const list = page.locator(".bmesh-viewport");
  // Once the narrow page is laid out.
  await expect
    .poll(() =>
      list.evaluate((element) => {
        element.scrollLeft = 200;
        return element.scrollLeft;
      }),
    )
    .toBe(200);
  for (let i = 0; i < 2; i += 1) {
    await page.evaluate(() => {
      const { draftSession } = window as unknown as {
        draftSession: { addDraft(seed: undefined, options: { focus: boolean }): void };
      };
      draftSession.addDraft(undefined, { focus: false });
    });
    await expect(drafts(page)).toHaveCount(1);
    await expect.poll(async () => (await across(page)).band).toBe(200);
    expect((await across(page)).list).toBe(200);
    await drafts(page)
      .locator('[data-bmesh-draft-action="remove"]')
      .evaluate((element: HTMLElement) => element.click());
    await expect(drafts(page)).toHaveCount(0);
    expect(await list.evaluate((element) => element.scrollLeft)).toBe(200);
  }
});

/** React calls this hook on every commit; for the next load of the page. */
const countCommits = (page: Page): Promise<unknown> =>
  page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.commits = 0;
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject: () => 1,
      onCommitFiberRoot: () => void (w.commits = (w.commits as number) + 1),
      onCommitFiberUnmount: () => {},
      onPostCommitFiberRoot: () => {},
    };
  });

/** The list draws rows ahead when the browser has time, and Firefox has it late: those are other commits. */
const atRest = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    const w = window as unknown as { commits: number };
    for (let before = -1, quiet = 0; quiet < 8; before = w.commits) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      quiet = w.commits === before ? quiet + 1 : 0;
    }
  });

test("PF-PASTE 500 rows are one commit of React, the shorter list and the rows below included", async ({
  page,
}) => {
  await countCommits(page);
  await page.reload();
  await expect(rows(page).first()).toBeVisible();
  await button(page, "New item").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  await atRest(page);
  const commits = await page.evaluate(async () => {
    const w = window as unknown as { commits: number };
    const before = w.commits;
    const data = new DataTransfer();
    const lines = Array.from({ length: 500 }, (_, i) => `Payee ${i}\t${i}.5`);
    data.setData("text/plain", lines.join("\n"));
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    document.activeElement!.dispatchEvent(event);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    return w.commits - before;
  });
  await expect(drafts(page)).toHaveCount(500);
  // Every row that shows has its fields, and the band has let go of the height that it was given.
  const band = await page.locator(".bmesh-drafts").evaluate((element) => {
    const { bottom } = element.getBoundingClientRect();
    const shown = [...element.querySelectorAll("[data-bmesh-draft-id]")].filter(
      (row) => row.getBoundingClientRect().top < bottom,
    );
    return {
      height: (element as HTMLElement).style.height,
      isDrawn: shown.every((row) => row.querySelector("[data-bmesh-draft-field]") !== null),
    };
  });
  expect(band).toEqual({ height: "", isDrawn: true });
  expect(commits).toBe(1);
});

/** What the example gives to its tests. */
interface Shown {
  readonly gridApi: {
    getSnapshot(): { readonly viewport: { readonly containerHeight: number } };
    subscribe(listener: () => void): () => void;
  };
  readonly draftSession: {
    addDraft(): unknown;
    readonly source: {
      add(): { readonly value: string };
      removeAll(ids: readonly string[]): void;
    };
  };
}

test("INV-24 a new item while the rows of a far scroll load does not say that there are no rows", async ({
  page,
}) => {
  const said = await page.evaluate(async () => {
    const { draftSession } = window as unknown as Shown;
    const list = document.querySelector(".bmesh-viewport")!;
    list.scrollTop = 30_000;
    await new Promise((resolve) => list.addEventListener("scroll", resolve, { once: true }));
    draftSession.addDraft();
    await Promise.resolve(); // React has drawn it
    await Promise.resolve();
    return document.querySelector(".bmesh-empty-state")?.textContent ?? "";
  });
  expect(said).toBe("");
});

test("INV-24 items that come and go in one task leave no blank room below the rows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 1600 });
  await button(page, "New item").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const { source } = (window as unknown as Shown).draftSession;
    source.removeAll(Array.from({ length: 30 }, () => source.add().value));
  });
  await page.waitForTimeout(500);
  await expect(drafts(page)).toHaveCount(1);
  const list = await page.locator(".bmesh-viewport").evaluate((element) => {
    const { gridApi } = window as unknown as Shown;
    const { bottom } = element.getBoundingClientRect();
    const ends = [...element.querySelectorAll("[data-bmesh-row-id]")].map(
      (row) => row.getBoundingClientRect().bottom,
    );
    return {
      isTold: gridApi.getSnapshot().viewport.containerHeight === element.clientHeight,
      blank: Math.max(0, Math.round(bottom - Math.max(...ends))),
    };
  });
  expect(list).toEqual({ isTold: true, blank: 0 });
});

test("PF-PASTE items that an app adds one by one take their room once", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 1400 });
  await button(page, "New item").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  await page.waitForTimeout(500);
  const lowest = await page.evaluate(async () => {
    const { draftSession, gridApi } = window as unknown as Shown;
    const told: number[] = [];
    const off = gridApi.subscribe(() => {
      told.push(gridApi.getSnapshot().viewport.containerHeight);
    });
    for (let i = 0; i < 8; i += 1) draftSession.source.add();
    await new Promise((resolve) => setTimeout(resolve, 500));
    off();
    return Math.min(...told) - document.querySelector(".bmesh-viewport")!.clientHeight;
  });
  // The grid is never told of a list that is shorter than the one that it gets.
  expect(lowest).toBeGreaterThanOrEqual(0);
});

test("PF-PASTE what an app adds or takes away in one task is drawn in one commit", async ({
  page,
}) => {
  await countCommits(page);
  await page.setViewportSize({ width: 1000, height: 1400 });
  await page.reload();
  await expect(rows(page).first()).toBeVisible();
  await button(page, "New item").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  await atRest(page);
  const run = (count: number, goes: boolean): Promise<{ commits: number; ms: number }> =>
    page.evaluate(
      async ([adds, isLeaving]) => {
        const { draftSession } = window as unknown as Shown;
        const w = window as unknown as { commits: number };
        const before = w.commits;
        const start = performance.now();
        const ids = Array.from({ length: adds }, () => draftSession.source.add().value);
        if (isLeaving) draftSession.source.removeAll(ids);
        const ms = performance.now() - start;
        await new Promise((resolve) => setTimeout(resolve, 700));
        return { commits: w.commits - before, ms };
      },
      [count, goes] as const,
    );
  const [some, gone, many] = [await run(8, false), await run(8, true), await run(400, false)];
  console.log("RUN", JSON.stringify([some, gone, many]));
  test.info().annotations.push({ type: "400 adds (ms)", description: String(many.ms) });
  await expect(drafts(page)).toHaveCount(409);
  expect([some, many].map(({ commits }) => commits)).toEqual([1, 1]);
  expect(gone.commits).toBeLessThanOrEqual(1);
});

test("INV-18 new items while the list reads: the list has as many rows as without them", async ({
  page,
}) => {
  await button(page, "New item").click();
  await expect(field(page, 0, "payee")).toBeFocused();
  await page.waitForTimeout(500);
  const fewest = await page.evaluate(async () => {
    const { draftSession, gridApi } = window as unknown as Shown;
    const api = gridApi as unknown as {
      refresh(): unknown;
      setSort(sort: unknown): unknown;
      subscribe(listener: () => void): () => void;
      getSnapshot(): {
        rows: unknown[];
        rowsStartOffset?: number;
        renderRowMetrics?: { totalHeight: number };
        viewport: { scrollTop: number; containerHeight: number };
      };
    };
    const list = document.querySelector(".bmesh-viewport")!;
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const ends: Record<string, number> = {};
    const acts: Record<string, () => unknown> = {
      refresh: () => api.refresh(),
      sort: () => api.setSort([{ field: "payee", direction: "desc" }]),
      // To the end of what is loaded, step by step: some windows are there in part.
      ...Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [
          `scroll ${i}`,
          async () => {
            list.scrollTop = 2_000 + i * 700;
            await new Promise((resolve) => {
              list.addEventListener("scroll", resolve, { once: true });
              setTimeout(resolve, 200);
            });
          },
        ]),
      ),
    };
    for (const [name, act] of Object.entries(acts)) {
      await act();
      const before = api.getSnapshot().rows.length;
      let least = Infinity;
      for (let i = 0; i < 3; i += 1) draftSession.source.add();
      least = Math.min(least, api.getSnapshot().rows.length);
      await Promise.resolve();
      await Promise.resolve();
      const { rows, rowsStartOffset = 0, renderRowMetrics, viewport } = api.getSnapshot();
      least = Math.min(least, rows.length);
      const end = rowsStartOffset + (renderRowMetrics?.totalHeight ?? 0);
      const isWhole =
        rowsStartOffset <= viewport.scrollTop &&
        end >= viewport.scrollTop + viewport.containerHeight;
      // Fewer rows only when they still go over the whole list.
      if (least === 0 || (least < before && !isWhole)) ends[name] = least;
      draftSession.source.removeAll(
        (draftSession.source as unknown as { getRowIds(): string[] }).getRowIds().slice(1),
      );
      await wait(60);
    }
    return ends;
  });
  expect(fewest).toEqual({});
});
