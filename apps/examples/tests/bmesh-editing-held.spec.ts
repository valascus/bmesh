/** T-ED-37: what the user sees around a saved row that stays until rows load (DV-12-23). */
import { expect, test, type Page } from "@playwright/test";
import type { HeldPage } from "./fixtures/held-live";

const open = async (page: Page, delay = 0): Promise<void> => {
  // Pages of 100 rows, as from a server; the example reads all 500 at once.
  await page.route(/examples\/editing\.tsx/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace(
        /locale: "en-GB",\s*interaction/,
        'locale: "en-GB", maxRowsPerRequest: 100, interaction',
      )
      .replace(
        "return Promise.resolve(ok({",
        `return new Promise((done) => setTimeout(done, ${delay})).then(() => ok({`,
      );
    expect(body).toContain("maxRowsPerRequest: 100");
    expect(body).toContain(`setTimeout(done, ${delay})`);
    await route.fulfill({ response, body });
  });
  await page.goto("/?example=editing");
  await page.getByLabel("Server answers after").selectOption({ label: "0 s" });
  await page.getByRole("columnheader", { name: /Amount/ }).click();
  await expect(page.locator('[data-bmesh-row-id="PAY-0001"]')).toBeVisible();
  // PAY-0001 is first in both orders; PAY-0002 is second only before the sort.
  await expect.poll(async () => (await shown(page))[1] ?? "PAY-0002").not.toBe("PAY-0002");
};
/** The rows that are in the viewport, from the top. */
const shown = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const box = document.querySelector(".bmesh-viewport")!.getBoundingClientRect();
    const head = document.querySelector("[role=columnheader]")!.getBoundingClientRect().bottom;
    return [...document.querySelectorAll<HTMLElement>("[data-bmesh-row-id^=PAY]")]
      .map((row) => ({ id: row.dataset.bmeshRowId!, at: row.getBoundingClientRect() }))
      .filter(({ at }) => at.top >= head - 1 && at.bottom <= box.bottom + 1)
      .sort((a, b) => a.at.top - b.at.top)
      .map(({ id }) => id)
      .filter((id, i, all) => all.indexOf(id) === i);
  });
const amount = (page: Page, id: string) =>
  page.locator(`[data-bmesh-row-id="${id}"] [data-bmesh-column-id="amount"]`);
const save = async (page: Page, id: string, value: string): Promise<void> => {
  await amount(page, id).dblclick();
  await page.locator(".bmesh-edit-host .bmesh-edit-input").fill(value);
  await page.keyboard.press("Enter");
  await expect(amount(page, id)).not.toHaveAttribute("aria-busy", /.*/);
  await expect(page.locator(".bmesh-edit-host .bmesh-edit-input")).toHaveCount(0);
};
const scrollTo = async (page: Page, top: number): Promise<void> => {
  await page.locator(".bmesh-viewport").evaluate((element, y) => (element.scrollTop = y), top);
  await page.waitForTimeout(400);
};

test("T-ED-37 a small scroll, with everything on screen loaded, leaves the saved row where it is", async ({
  page,
}) => {
  await open(page);
  const before = await shown(page);
  const id = before[6]!;
  await save(page, id, "99999");
  expect(await shown(page)).toEqual(before);
  await scrollTo(page, 40);
  expect(await shown(page)).toContain(id);
});

test("T-ED-37 the end of the list is there while a saved row is being edited", async ({ page }) => {
  await open(page);
  const before = await shown(page);
  // Their real places are near the row that the user jumps to.
  await save(page, before[2]!, "4000.5");
  await save(page, before[3]!, "3900.5");
  await amount(page, before[2]!).dblclick();
  const height = (): Promise<number> =>
    page.locator(".bmesh-viewport").evaluate((element) => element.scrollHeight);
  const whole = await height();
  await scrollTo(page, whole * 0.76);
  expect(await height()).toBeGreaterThan(whole - 100);
});

test("T-ED-37 in no frame is a row there twice, and the scroll position and a focus elsewhere stay", async ({
  page,
}) => {
  await open(page, 120);
  const before = await shown(page);
  await save(page, before[4]!, "1.5");
  // The cell with the focus of the grid goes to a place that is not loaded.
  await save(page, before[2]!, "4000.5");
  const button = page.getByRole("button", { name: "Refresh" });
  await button.focus();
  await page.evaluate(() => {
    const frames: string[][] = [];
    Object.assign(window, { frames });
    const look = (): void => {
      const box = document.querySelector(".bmesh-viewport")!.getBoundingClientRect();
      // One pane has each row once.
      const rows = [...document.querySelectorAll<HTMLElement>('[data-bmesh-column-id="amount"]')]
        .map((cell) => cell.closest<HTMLElement>("[data-bmesh-row-id^=PAY]"))
        .filter((row): row is HTMLElement => row !== null)
        .filter((row) => {
          const at = row.getBoundingClientRect();
          return at.bottom > box.top && at.top < box.bottom;
        });
      frames.push(rows.map((row) => row.dataset.bmeshRowId!));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  for (const top of [900, 2_600, 3_400, 9_000, 3_000, 0]) {
    await scrollTo(page, top);
    // It takes in what left from above: two rows at most.
    const now = await page.locator(".bmesh-viewport").evaluate((element) => element.scrollTop);
    expect(Math.abs(now - top)).toBeLessThanOrEqual(64);
    await expect(button).toBeFocused();
  }
  const frames = await page.evaluate(() => (window as unknown as { frames: string[][] }).frames);
  expect(frames.length).toBeGreaterThan(30);
  expect(frames.filter((ids) => new Set(ids).size < ids.length)).toEqual([]);
  expect(await shown(page)).not.toContain(before[2]);
});

/** Turns the wheel over the rows without a stop. */
const turn = async (page: Page, times: number, by: number): Promise<void> => {
  const box = (await page.locator(".bmesh-viewport").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < times; i += 1) {
    await page.mouse.wheel(0, by);
    await page.waitForTimeout(16);
  }
};

interface Frame {
  readonly top: number;
  /** Where the rows are on screen, by id. */
  readonly rows: Record<string, number>;
}
/** Notes in each frame what is painted, until `stop` is called in the page. */
const watch = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const frames: Frame[] = [];
    let isOn = true;
    const look = (): void => {
      const viewport = document.querySelector<HTMLElement>(".bmesh-viewport")!;
      const box = viewport.getBoundingClientRect();
      const rows: Record<string, number> = {};
      for (const cell of document.querySelectorAll('[data-bmesh-column-id="amount"]')) {
        const row = cell.closest<HTMLElement>("[data-bmesh-row-id^=PAY]");
        const at = row?.getBoundingClientRect();
        if (at && at.bottom > box.top && at.top < box.bottom) {
          rows[row!.dataset.bmeshRowId!] = at.top - box.top;
        }
      }
      frames.push({ top: viewport.scrollTop, rows });
      if (isOn) requestAnimationFrame(look);
    };
    Object.assign(window, { watched: frames, stop: () => (isOn = false) });
    requestAnimationFrame(look);
  });
const watched = (page: Page): Promise<readonly Frame[]> =>
  page.evaluate(() => {
    const target = window as unknown as { watched: Frame[]; stop(): void };
    target.stop();
    return target.watched;
  });
/**
 * How far the rows went on screen from frame to frame, by the rows that both frames have: what a user sees
 * of a scroll. All of them go together, but for the one that is held.
 */
const steps = (frames: readonly Frame[], held: string): { by: number; isTorn: boolean }[] =>
  frames.slice(1).flatMap((next, i) => {
    const moves = Object.entries(next.rows).flatMap(([id, y]) => {
      const before = frames[i]!.rows[id];
      return before === undefined || id === held ? [] : [Math.round(y - before)];
    });
    if (moves.length === 0) return [];
    return [{ by: moves[0]!, isTorn: new Set(moves).size > 1 }];
  });

for (const isUp of [false, true]) {
  test(`T-ED-37 the wheel turns without a stop while a held row goes from above: no row jumps (${isUp ? "up" : "down"})`, async ({
    page,
  }) => {
    await open(page, 60);
    if (isUp) await scrollTo(page, 7_000);
    const id = (await shown(page))[isUp ? 12 : 2]!;
    // Far away: below when the wheel goes down, above when it goes up.
    await save(page, id, isUp ? "2.5" : "4990.5");
    await watch(page);
    await turn(page, 90, isUp ? -48 : 48);
    await page.waitForTimeout(500);
    const frames = await watched(page);
    expect(Object.keys(frames.at(-1)!.rows)).not.toContain(id);
    const seen = steps(frames, id);
    expect(seen.length).toBeGreaterThan(40);
    expect(seen.filter(({ isTorn }) => isTorn)).toEqual([]);
    // The wheel goes one way, and so does every row: one that jumps by a row goes back, or too far.
    const back = seen.filter(({ by }) => (isUp ? by < 0 : by > 0));
    expect(back).toEqual([]);
    const all = seen.reduce((sum, { by }) => sum + Math.abs(by), 0);
    expect(all).toBe(90 * 48);
  });
}

test("T-ED-37 the wheel goes on from a cell that was clicked right after a sort, before all its columns are drawn", async ({
  page,
}) => {
  await open(page);
  await amount(page, (await shown(page))[2]!).click();
  await turn(page, 30, 48);
  await page.waitForTimeout(500);
  expect(await page.locator(".bmesh-viewport").evaluate((element) => element.scrollTop)).toBe(
    30 * 48,
  );
});

for (const count of [1, 40]) {
  test(`T-ED-37 at the end of the list, after a held row went, ${count} rows of a colleague come in above: it does not go blank`, async ({
    page,
  }) => {
    await page.goto("/tests/fixtures/held-live.html");
    await expect(page.locator('[data-bmesh-row-id="r0"]').first()).toBeVisible();
    await page.evaluate(() => (window as unknown as { held: HeldPage }).held.save("r2", 150));
    const viewport = page.locator(".bmesh-viewport");
    // Rows load on the way, and the saved row goes; from then on the first row on screen keeps its place.
    for (let i = 0; i < 3; i += 1) {
      await viewport.evaluate((element) => (element.scrollTop = element.scrollHeight));
      await page.waitForTimeout(300);
    }
    const look = () =>
      page.evaluate(() => {
        const { held } = window as unknown as { held: HeldPage };
        const element = document.querySelector(".bmesh-viewport")!;
        return {
          place: Math.round(held.placeOf("r299") ?? -1),
          apart: Math.round(held.api.getScroll().top - element.scrollTop),
        };
      });
    const before = await look();
    expect(before.place).toBeGreaterThan(0);
    await page.evaluate((n) => (window as unknown as { held: HeldPage }).held.insert(n), count);
    await page.waitForTimeout(500);
    // The scroll position is written before the list has its new height, and once more when it has it.
    expect(await look()).toEqual({ ...before, apart: 0 });
  });
}
