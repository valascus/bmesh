/** Keyboard, open row, scrolling, the shell, the toolbar, money and axe (R-PRO-18, -24, -41, -49 to -51) on the Items page. */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { exemptBodyScroller } from "../axe-exemption";
import {
  asked,
  bulkBar,
  cell,
  dialog,
  forget,
  header,
  inDialog,
  items,
  open,
  openLayout,
  paneOf,
  panel,
  row,
  rows,
  SELECTION,
  settle,
  sum,
  toolbar,
  viewport,
} from "./page";

const idAt = async (page: Page, index: number): Promise<string> =>
  (await rows(page).nth(index).getAttribute("data-bmesh-row-id"))!;
const focused = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement?.closest("[data-bmesh-column-id]");
    return [
      at?.closest("[data-bmesh-row-id]")?.getAttribute("data-bmesh-row-id") ?? "header",
      at?.getAttribute("data-bmesh-column-id"),
    ];
  });

test("T-PX-18 R-PRO-18: the whole list by keyboard, in Firefox too", async ({ page }) => {
  await open(page);
  const ids = await Promise.all([0, 1].map((i) => idAt(page, i)));
  await toolbar(page).getByRole("button", { name: "New item" }).focus();
  await page.keyboard.press("Tab");
  await expect.poll(() => focused(page)).toEqual(["header", SELECTION]);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => focused(page)).toEqual([ids[0], "status"]);
  await page.keyboard.press("End");
  await expect.poll(() => focused(page)).toEqual([ids[0], "actions"]);
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => focused(page)).toEqual([ids[1], SELECTION]);
  await page.keyboard.press("Space");
  await expect(bulkBar(page)).toContainText("1 item selected");

  // To the last item and back; what is between is not read.
  await settle(page);
  await forget(page);
  await page.keyboard.press("Control+End");
  await expect.poll(async () => (await focused(page))[1]).toBe("actions");
  await expect(viewport(page).locator("[aria-rowindex='4533'] :focus")).toHaveCount(1);
  await settle(page);
  expect((await asked(page)).filter((r) => r.includes("/rows/")).length).toBeLessThanOrEqual(2);
  await page.keyboard.press("Control+Home");
  await expect.poll(() => focused(page)).toEqual([ids[0], SELECTION]);
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => focused(page)).toEqual(["header", SELECTION]);

  // Sort, open the menu and leave: one tab stop.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(header(page, "status")).toHaveAttribute("aria-sort", "ascending");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Sort ascending" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => focused(page)).toEqual(["header", "status"]);
  await page.keyboard.press("Tab");
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest('[role="treegrid"]') === null))
    .toBe(true);
});

test("T-PX-24 R-PRO-24: click and Enter open the panel; Escape gives the focus back, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const [a, b] = [await idAt(page, 1), await idAt(page, 2)];
  const all = await items(page);
  const of = (id: string) => all.find((i) => i.id === id)!;
  // A cell that cannot be edited: there Enter opens the item.
  await cell(page, a, "account").click();
  await expect(panel(page).getByRole("heading")).toHaveText(of(a).reference);
  await expect(panel(page)).toContainText(`${sum([of(a).amount])} ${of(a).currency}`);
  await expect(row(page, a)).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("ArrowDown");
  await expect(panel(page).getByRole("heading")).toHaveText(of(a).reference);
  await page.keyboard.press("Enter");
  await expect(panel(page).getByRole("heading")).toHaveText(of(b).reference);
  await expect(viewport(page).locator('[aria-current="true"]')).toHaveCount(1);
  await panel(page).getByRole("button", { name: "Close" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(async () => (await focused(page))[0]).toBe(b);

  // Shift makes a range, and the checkbox ticks: neither opens.
  await cell(page, a, "description").click({ modifiers: ["Shift"] });
  await cell(page, a, SELECTION).click();
  await expect(panel(page)).toHaveCount(0);
});

test("T-PX-24 R-PRO-24: the panel closes when somebody removes the item, and the list has the focus, in Firefox too", async ({
  page,
}) => {
  await open(page);
  const id = await idAt(page, 1);
  await cell(page, id, "account").click();
  await expect(panel(page)).toBeVisible();
  // Its delete waits with the other changes until the user refreshes the list.
  await page.getByRole("button", { name: "Somebody removes the open item" }).click();
  const refresh = page.locator(".iw-banner").getByRole("button", { name: "Refresh" });
  await expect(refresh).toBeVisible();
  await expect(panel(page)).toBeVisible();
  await panel(page).getByRole("button", { name: "Close" }).focus();
  // By a key of the page, so that the focus is in the panel when it goes.
  await refresh.evaluate((button: HTMLElement) => button.click());
  await expect(row(page, id)).toHaveCount(0);
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator(".iw-toast")).toHaveText(
    "Updated. The open item is not in the list any more",
  );
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="treegrid"]')))
    .toBe(true);
});

test("T-PX-24 R-PRO-24: the open item follows its own changes, also when it is scrolled away", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const id = (
    await rows(page).evaluateAll((r) => r.map((e) => e.getAttribute("data-bmesh-row-id")!))
  ).find((i) => all.find((x) => x.id === i)!.status === "case")!;
  await cell(page, id, "description").click();
  await expect(panel(page)).toContainText("Outstanding, case");
  const ledger = id.replace("bank", "ledger");
  await page.evaluate(
    (ids) => {
      type Harness = {
        itemsWorkbench: { server: { act(k: string, t: object): Promise<unknown> } };
      };
      return (window as unknown as Harness).itemsWorkbench.server.act("match", { ids });
    },
    [id, ledger],
  );
  await viewport(page).evaluate((el) => el.scrollTo(0, 60_000));
  await expect(row(page, id)).not.toBeInViewport();
  await page.locator(".iw-banner").getByRole("button", { name: "Refresh" }).click();
  await expect(panel(page).locator(".bmesh-cell-finance-status")).toHaveText("Matched");
});

test("T-PX-41 R-PRO-41: the page draws the same few rows anywhere in the list", async ({
  page,
}) => {
  await open(page);
  const drawn = async (top: number) => {
    await viewport(page).evaluate((el, y) => el.scrollTo(0, y), top);
    await settle(page);
    return paneOf(page).evaluate((el) => ({
      rows: el.querySelectorAll("[data-bmesh-row-id]").length,
      nodes: el.querySelectorAll('[role="treegrid"] *').length,
    }));
  };
  const seen = [await drawn(20_000), await drawn(80_000), await drawn(140_000)];
  const visible = await viewport(page).evaluate((el) => Math.ceil(el.clientHeight / 36));
  for (const { rows: count, nodes } of seen) {
    expect(count).toBeLessThanOrEqual(visible + 22);
    expect(nodes).toBeLessThanOrEqual(2_500);
  }
  expect(
    Math.max(...seen.map((s) => s.nodes)) / Math.min(...seen.map((s) => s.nodes)),
  ).toBeLessThan(1.1);
});

test("T-PX-41 R-PRO-41: a scroll touches neither the toolbar nor the header nor the totals", async ({
  page,
}) => {
  await open(page);
  await expect(paneOf(page).locator(".bmesh-header")).not.toHaveAttribute("data-bmesh-settling");
  await settle(page);
  await page.evaluate(() => {
    const w = window as unknown as { chrome: string[] };
    w.chrome = [];
    const observer = new MutationObserver((records) => {
      for (const r of records) w.chrome.push(`${r.type} ${(r.target as Element).className}`);
    });
    for (const part of document.querySelectorAll(
      ".iw-header, .iw-toolbar, .bmesh-header, .bmesh-totals",
    )) {
      observer.observe(part, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    }
  });
  for (const top of [2_000, 30_000, 90_000]) {
    await viewport(page).evaluate((el, y) => el.scrollTo(0, y), top);
    await settle(page);
  }
  expect(await page.evaluate(() => (window as unknown as { chrome: string[] }).chrome)).toEqual([]);
});

test("T-PX-49 R-PRO-49: the panel starts below the page header, also when that wraps", async ({
  page,
}) => {
  await open(page);
  await cell(page, await idAt(page, 1), "description").click();
  const gap = async () => {
    const [head, side] = [
      (await page.locator(".iw-header").boundingBox())!,
      (await panel(page).boundingBox())!,
    ];
    return Math.abs(side.y - head.y - head.height);
  };
  await expect.poll(gap).toBeLessThanOrEqual(1);
  const before = (await page.locator(".iw-header").boundingBox())!.height;
  await page.setViewportSize({ width: 480, height: 900 });
  await expect
    .poll(async () => (await page.locator(".iw-header").boundingBox())!.height)
    .toBeGreaterThan(before);
  await expect.poll(gap).toBeLessThanOrEqual(1);
});

test("T-PX-49 R-PRO-49: another page closes the panel, and the look goes along", async ({
  page,
}) => {
  await open(page);
  await inDialog(page, "Customise", async (d) => {
    await d.getByLabel("Compact").check();
    await d.getByLabel("Banded rows").check();
  });
  await cell(page, await idAt(page, 1), "description").click();
  await expect(panel(page)).toBeVisible();
  // To another layout of this page, and to another page and back.
  await openLayout(page, "Split");
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole("link", { name: "Basic grid" }).click();
  await expect(page.locator('[data-bmesh-row-id="0"]')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("bmesh-reference-look"))).toBe(
    '{"density":"compact","banded":true,"lines":"horizontal"}',
  );
  await page
    .locator(".examples-nav, nav")
    .getByRole("link", { name: "Items", exact: true })
    .first()
    .click();
  await expect(rows(page, "bank").first()).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(async () => (await rows(page, "bank").first().boundingBox())!.height).toBe(28);
});

test("T-PX-50 R-PRO-50: opening a popover renders nothing of the grid; its content comes with it", async ({
  page,
}) => {
  await open(page);
  await settle(page);
  await forget(page);
  await page.evaluate(() => {
    const w = window as unknown as { changes: string[] };
    w.changes = [];
    new MutationObserver((all) => {
      // A dialog hides the page behind it from the accessibility tree: that is no render.
      const records = all.filter((r) => r.attributeName !== "aria-hidden");
      w.changes.push(
        ...records.map((r) => `${r.type} ${r.attributeName} ${(r.target as Element).className}`),
      );
    }).observe(document.querySelector('[role="treegrid"]')!, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });
  for (const name of [/^Status/, /^Filters/, /^Group/, "Customise", "Columns"]) {
    await expect(dialog(page)).toHaveCount(0);
    await toolbar(page).getByRole("button", { name }).click();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(toolbar(page).getByRole("button", { name })).toBeFocused();
  }
  expect(await page.evaluate(() => (window as unknown as { changes: string[] }).changes)).toEqual(
    [],
  );
  expect(await asked(page)).toEqual([]);

  // "Clear filters" is there when there is something to clear.
  const clear = toolbar(page).getByRole("button", { name: "Clear filters" });
  await expect(clear).toHaveCount(0);
  await toolbar(page).getByRole("searchbox").fill("x");
  await expect(clear).toBeVisible();
  await toolbar(page).getByRole("searchbox").fill("");
  await expect(clear).toHaveCount(0);
});

test("T-PX-51 R-PRO-51: the sums are exact to the last digit, and ticked rows survive a filter", async ({
  page,
}) => {
  await open(page);
  const all = await items(page);
  const total = paneOf(page).locator('[data-bmesh-total="amount"]');
  // Added as whole numbers of pennies in the test, over all 4,532 items.
  for (const currency of ["EUR", "GBP", "JPY", "USD"]) {
    const exact = sum(all.filter((i) => i.currency === currency).map((i) => i.amount));
    await expect(total).toContainText(`${currency} ${exact}`);
  }
  const ids = [await idAt(page, 0), await idAt(page, 3)];
  for (const id of ids) await cell(page, id, SELECTION).click();
  await toolbar(page).getByRole("searchbox").fill("no such item");
  await expect(bulkBar(page)).toContainText("2 items selected, 2 not in the current filter");
  await toolbar(page).getByRole("searchbox").fill("");
  for (const id of ids) await expect(cell(page, id, SELECTION).getByRole("checkbox")).toBeChecked();
});

for (const theme of ["Light", "Dark"] as const) {
  test(`T-PX-50 R-NFR-02: axe finds nothing in the ${theme.toLowerCase()} theme`, async ({
    page,
  }) => {
    test.slow(); // seven analyses
    await open(page);
    await page.getByLabel("Theme").selectOption({ label: theme });
    const check = async (state: string): Promise<void> => {
      const { violations } = await new AxeBuilder({ page })
        .include(".iw-page")
        .include(".iw-popups")
        .analyze();
      expect(
        exemptBodyScroller(violations).map(
          (v) => `${state}: ${v.id} ${v.nodes.map((n) => n.html.slice(0, 160)).join(" | ")}`,
        ),
      ).toEqual([]);
    };
    await check("list");
    await cell(page, await idAt(page, 1), "description").click();
    await page.keyboard.press("F2");
    await expect(page.getByRole("textbox", { name: /^Description of / })).toBeFocused();
    await check("an open editor");
    await page.keyboard.press("Escape");
    await cell(page, await idAt(page, 1), "description").click();
    await cell(page, await idAt(page, 2), SELECTION).click();
    await page.getByRole("button", { name: "Somebody matches items" }).click();
    await expect(page.locator(".iw-banner")).toBeVisible();
    await check("panel, bulk bar and banner");
    await inDialog(page, /^Status/, async (d) => {
      await d.getByLabel("Exempted").check();
      await check("status dialog");
    });
    await inDialog(page, /^Group/, (d) =>
      d.getByRole("button", { name: "Group by Currency" }).click(),
    );
    await openLayout(page, "Split");
    await check("two lists");
    await toolbar(page, "bank").getByRole("button", { name: "New item" }).click();
    await expect(page.getByRole("region", { name: "New bank items" })).toBeVisible();
    await check("new items");
    await page.keyboard.press("Tab");
    await page
      .getByRole("region", { name: "New bank items" })
      .getByRole("button", { name: "Discard" })
      .click();
    await page.getByRole("button", { name: "Share view" }).click();
    await expect(dialog(page)).toBeVisible();
    await check("share dialog");
  });
}

test("T-PX-52 the page renders once before its first rows", async ({ page }) => {
  // React tells its development tools of each commit: this counts those in which the page itself ran.
  await page.addInitScript(() => {
    interface Fiber {
      type: { name?: string } | null;
      flags: number;
      child: Fiber | null;
      sibling: Fiber | null;
    }
    let last: Fiber | undefined;
    const count = { renders: 0, rowsAt: 0 };
    const find = (fiber: Fiber | null): Fiber | undefined => {
      for (let at = fiber; at; at = at.sibling) {
        if (at.type?.name === "ItemsWorkbenchExample") return at;
        const below = find(at.child);
        if (below) return below;
      }
      return undefined;
    };
    Object.assign(window, {
      pageRenders: count,
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        supportsFiber: true,
        // Asked for by the refresh runtime of the dev server.
        renderers: new Map(),
        onScheduleFiberRoot: () => {},
        inject: () => 1,
        onCommitFiberUnmount: () => {},
        onCommitFiberRoot: (_: number, root: { current: Fiber }) => {
          const fiber = find(root.current.child);
          // A commit elsewhere leaves the fiber as it was; 1 says that the component ran.
          const ran = fiber !== undefined && fiber !== last && (fiber.flags & 1) !== 0;
          last = fiber;
          if (ran && count.rowsAt === 0) count.renders += 1;
          if (document.querySelector(".bmesh-row[data-bmesh-row-id]")) count.rowsAt ||= 1;
        },
      },
    });
  });
  await page.goto("/?example=items-workbench");
  await expect(page.locator(".bmesh-row").first()).toBeVisible();
  const count = await page.evaluate(
    () => (window as unknown as { pageRenders: { renders: number; rowsAt: number } }).pageRenders,
  );
  expect(count).toEqual({ renders: 1, rowsAt: 1 });
});
