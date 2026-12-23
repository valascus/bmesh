/**
 * A plain-text column narrower than its text must not paint outside its cell.
 *
 * `redPixels` looks at the picture: the column under test is the only red text on the page (the
 * rest is blue, whose subpixel fringes are never red), so a red pixel outside that column's cells is
 * text printed over a neighbour. `escapingAfter` looks at the geometry right after the next paint:
 * the text box of every cell that does not clip must lie inside the cell.
 */
import { expect, test, type Page } from "@playwright/test";
import type { ClipPage } from "./fixtures/cell-clip";

declare global {
  interface Window {
    clip: ClipPage;
    firstRows?: FirstRows;
  }
}

/** The first rows, as `watchFirstRows` saw them. */
interface FirstRows {
  /** Styles read from a cell of a row by the commit that brought the rows. */
  readonly reads: number;
  /** Cells whose answer changed after they were in the document. */
  readonly rewritten: number;
  /** Columns with a cell without a clip, just before the first paint. */
  readonly fitting: readonly string[];
  /** `ClipPage.escaping()` at the same moment. */
  readonly escaping: readonly string[];
}

const SHORT = "short";
const LONG = "a much longer text than the column can hold 1234567890";
const FITS = "[data-bmesh-fits]";
const COLUMNS = ["pinned", "start", "end", "center"] as const;

const open = async (
  page: Page,
  options: { red: string; text: string; dir?: "ltr" | "rtl"; mixed?: "1" },
): Promise<void> => {
  const query = new URLSearchParams({ dir: "ltr", ...options });
  await page.goto(`/tests/fixtures/cell-clip.html?${query.toString()}`);
  await expect(page.locator('.bmesh-viewport [data-bmesh-column-id="start"]').first()).toHaveText(
    options.text,
  );
  // The first decision waits for an idle moment; the short "gap" columns always end up unclipped.
  await expect(page.locator(`[data-bmesh-column-id="gap1"]${FITS}`).first()).toBeAttached();
};

/** Red pixels outside (`stray`) and inside (`own`) the cells of `columnId`. */
const redPixels = async (page: Page, columnId: string) => {
  const image = (await page.screenshot()).toString("base64");
  return page.evaluate(
    async ([data, id]) => {
      const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      const { data: rgba, width, height } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const viewport = document.querySelector(".bmesh-viewport")!.getBoundingClientRect();
      const rects = [
        ...document.querySelectorAll(`.bmesh-viewport [data-bmesh-column-id="${id}"]`),
      ].map((cell) => cell.getBoundingClientRect());
      let own = 0;
      let stray = 0;
      for (let y = Math.ceil(viewport.top); y < Math.min(height, viewport.bottom); y += 1) {
        for (let x = 0; x < width; x += 1) {
          const at = (y * width + x) * 4;
          if (rgba[at]! < 200 || rgba[at + 1]! > 140 || rgba[at + 2]! > 140) continue;
          const inside = rects.some(
            (r) => x >= Math.floor(r.left) && x < r.right && y >= Math.floor(r.top) && y < r.bottom,
          );
          if (inside) own += 1;
          else stray += 1;
        }
      }
      return { own, stray };
    },
    [image, columnId] as const,
  );
};

/** Runs `change`, waits for the next painted frame and lists unclipped cells whose text escapes. */
const escapingAfter = (page: Page, change: string): Promise<string[]> =>
  page.evaluate(async (source) => {
    const run = new Function("clip", `return (${source})(clip)`) as (clip: ClipPage) => unknown;
    await run(window.clip);
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(0);
      });
    });
    const out: string[] = [];
    for (const cell of document.querySelectorAll<HTMLElement>(
      ".bmesh-viewport [data-bmesh-host-text]",
    )) {
      if (getComputedStyle(cell).overflowX !== "visible") continue;
      const range = document.createRange();
      range.selectNodeContents(cell);
      const text = range.getBoundingClientRect();
      const box = cell.getBoundingClientRect();
      if (
        text.left < box.left ||
        text.right > box.right ||
        text.top < box.top ||
        text.bottom > box.bottom
      ) {
        out.push(`${cell.dataset.bmeshColumnId}: ${cell.textContent}`);
      }
    }
    return out;
  }, change);

const fitting = (page: Page, columnId: string) =>
  page.locator(`.bmesh-viewport [data-bmesh-column-id="${columnId}"]${FITS}`);

test("the pixel check sees a cell that prints over its neighbour", async ({ page }) => {
  await open(page, { red: "start", text: LONG });
  await page.addStyleTag({
    content:
      ".bmesh-viewport .bmesh-cell { overflow: visible !important; contain: none !important }",
  });
  expect((await redPixels(page, "start")).stray).toBeGreaterThan(100);
});

for (const dir of ["ltr", "rtl"] as const) {
  for (const column of COLUMNS) {
    test(`${dir}: long text in the "${column}" column stays inside its cells`, async ({ page }) => {
      await open(page, { red: column, text: LONG, dir });
      await expect(fitting(page, column)).toHaveCount(0);
      const { own, stray } = await redPixels(page, column);
      expect(own).toBeGreaterThan(100);
      expect(stray).toBe(0);
      expect(await escapingAfter(page, "() => {}")).toEqual([]);
    });
  }

  test(`${dir}: scrolled main text stays out of the pinned column`, async ({ page }) => {
    await open(page, { red: "start", text: LONG, dir });
    await page.evaluate(
      (sign) => {
        const viewport = document.querySelector(".bmesh-viewport")!;
        viewport.scrollLeft = sign * 60;
      },
      dir === "rtl" ? -1 : 1,
    );
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    const { stray } = await redPixels(page, "start");
    expect(stray).toBe(0);
    const covered = await page.evaluate(() => {
      const pinned = document.querySelector('.bmesh-viewport [data-bmesh-column-id="pinned"]')!;
      const box = pinned.getBoundingClientRect();
      return document.elementFromPoint(box.left + box.width / 2, box.top + 5) === pinned;
    });
    expect(covered).toBe(true);
  });
}

test("a live patch that lengthens the text clips it in the same frame, and back", async ({
  page,
}) => {
  await open(page, { red: "start", text: SHORT });
  for (const column of COLUMNS) await expect(fitting(page, column).first()).toBeAttached();
  expect(await escapingAfter(page, `(clip) => clip.setText(${JSON.stringify(LONG)})`)).toEqual([]);
  await expect(page.locator('[data-bmesh-column-id="start"]').nth(1)).toHaveText(LONG);
  for (const column of COLUMNS) await expect(fitting(page, column)).toHaveCount(0);
  expect((await redPixels(page, "start")).stray).toBe(0);
  await escapingAfter(page, `(clip) => clip.setText(${JSON.stringify(SHORT)})`);
  for (const column of COLUMNS) await expect(fitting(page, column).first()).toBeAttached();
});

test("resizing a column re-decides its cells", async ({ page }) => {
  await open(page, { red: "start", text: "medium text" });
  await expect(fitting(page, "start").first()).toBeAttached();
  expect(await escapingAfter(page, '(clip) => clip.api.setColumnWidth("start", 45)')).toEqual([]);
  await expect(fitting(page, "start")).toHaveCount(0);
  expect((await redPixels(page, "start")).stray).toBe(0);
  await escapingAfter(page, '(clip) => clip.api.setColumnWidth("start", 160)');
  await expect(fitting(page, "start").first()).toBeAttached();
  await expect(fitting(page, "end").first()).toBeAttached();
});

test("a density change re-decides the cells before it paints", async ({ page }) => {
  // 12 px font and 6 px padding fit in 100 px; the comfortable 14 px and 12 px padding do not.
  await open(page, { red: "start", text: "nearly full" });
  await page.evaluate(() => window.clip.api.setColumnWidth("start", 84));
  await expect(fitting(page, "start").first()).toBeAttached();
  const setDensity = (name: string) =>
    `() => { document.getElementById("app").dataset.bmeshDensity = "${name}"; }`;
  expect(await escapingAfter(page, setDensity("comfortable"))).toEqual([]);
  await expect(fitting(page, "start")).toHaveCount(0);
  expect((await redPixels(page, "start")).stray).toBe(0);
  await escapingAfter(page, setDensity("compact"));
  await expect(fitting(page, "start").first()).toBeAttached();
  // A row shorter than the line clips too.
  await escapingAfter(page, "(clip) => clip.api.setViewport({ rowHeight: 14 })");
  await expect(fitting(page, "start")).toHaveCount(0);
});

test("a web font that loads late and is wider re-decides the cells before it paints", async ({
  page,
}) => {
  await open(page, { red: "start", text: "medium text" });
  await expect(fitting(page, "start").first()).toBeAttached();
  const loadFont = `async () => {
    const face = new FontFace("LateFont", 'local("Arial"), local("Liberation Sans"), local("DejaVu Sans")', { sizeAdjust: "250%" });
    document.fonts.add(await face.load());
  }`;
  const before = await page.evaluate(() => {
    const cell = document.querySelector('.bmesh-viewport [data-bmesh-column-id="start"]')!;
    return cell.scrollWidth;
  });
  expect(await escapingAfter(page, loadFont)).toEqual([]);
  const after = await page.evaluate(() => {
    const cell = document.querySelector('.bmesh-viewport [data-bmesh-column-id="start"]')!;
    return cell.scrollWidth;
  });
  expect(after).toBeGreaterThan(before); // the font really changed the text
  await expect(fitting(page, "start")).toHaveCount(0);
  expect((await redPixels(page, "start")).stray).toBe(0);
});

test("app row classes keep the clip: they may change the font", async ({ page }) => {
  await open(page, { red: "start", text: "medium text" });
  await page.addStyleTag({ content: ".big { font-size: 40px }" });
  expect(await escapingAfter(page, '(clip) => clip.api.highlight(["1"], "big")')).toEqual([]);
  expect((await redPixels(page, "start")).stray).toBe(0);
});

test("T-CF-01 a theme rule for one column re-decides its cells", async ({ page }) => {
  await open(page, { red: "start", text: "medium text" });
  await expect(
    page.locator(`.bmesh-viewport [data-bmesh-column-id="start"]${FITS}`).first(),
  ).toBeAttached();
  await page.addStyleTag({
    content: '[data-dark] .bmesh-cell[data-bmesh-column-id="start"] { font-size: 24px }',
  });
  expect(
    await escapingAfter(page, '() => { document.documentElement.dataset.dark = ""; }'),
  ).toEqual([]);
});

test("T-CF-02 a selected-row rule of the app re-decides its cells", async ({ page }) => {
  await open(page, { red: "start", text: "medium text" });
  await page.addStyleTag({
    content: ".bmesh-row-selected .bmesh-cell { font-size: 24px }",
  });
  expect(
    await escapingAfter(page, '(clip) => clip.api.selectRows(["1"], { replace: true })'),
  ).toEqual([]);
});

test("T-CF-09 selected rows get their clip back only while an app rule enlarges them", async ({
  page,
}) => {
  await open(page, { red: "start", text: "medium text" });
  await expect(fitting(page, "start").first()).toBeAttached();
  const select = '(clip) => clip.api.selectRows(["1", "2"], { replace: true })';
  const clipped = page.locator(".bmesh-viewport .bmesh-row-selected[data-bmesh-row-clip]");
  expect(await escapingAfter(page, select)).toEqual([]);
  await expect(page.locator('.bmesh-viewport [data-bmesh-row-id="1"]')).toHaveClass(
    /bmesh-row-selected/,
  );
  await expect(clipped).toHaveCount(0);
  // The rule starts to apply while the rows are selected, to odd rows only: decided before the paint.
  await page.addStyleTag({
    content:
      '[data-dark] [data-bmesh-row-parity="odd"][aria-selected] .bmesh-cell { font-size: 24px }',
  });
  expect(
    await escapingAfter(page, '() => { document.documentElement.dataset.dark = ""; }'),
  ).toEqual([]);
  await expect(clipped).toHaveCount(2);
  expect(
    await escapingAfter(page, "() => { delete document.documentElement.dataset.dark; }"),
  ).toEqual([]);
  await expect(clipped).toHaveCount(0);
});

const DARK = '() => { document.documentElement.dataset.dark = ""; }';
const START = '.bmesh-cell[data-bmesh-column-id="start"]';

/** Rules for a whole column that start to apply later: the probe cells see them. */
const COLUMN_RULES: Readonly<Record<string, string>> = {
  "letter-spacing": `[data-dark] ${START} { letter-spacing: 8px }`,
  "font-weight and family": `[data-dark] ${START} { font: 900 17px "Arial Black", Impact, sans-serif }`,
  padding: `[data-dark] ${START} { padding-inline: 30px }`,
  "line height": `[data-dark] ${START} { line-height: 60px }`,
  "size adjustment": `[data-dark] ${START} { font-size-adjust: 1.1 }`,
  "text-transform": `[data-dark] ${START} { text-transform: uppercase; font-size: 15px }`,
  "odd rows only": `[data-dark] [data-bmesh-row-parity="odd"] ${START} { font-size: 24px }`,
  "even rows only": `[data-dark] [data-bmesh-row-parity="even"] ${START} { font-size: 24px }`,
  "the main pane": "[data-dark] .bmesh-row-main .bmesh-cell { font-size: 24px }",
  "the pinned pane": "[data-dark] .bmesh-pane-start .bmesh-cell { font-size: 24px }",
  "a theme variable": "[data-dark] #app { --bmesh-font-size: 24px; font-size: 24px }",
  "column type": '[data-dark] .bmesh-cell[data-bmesh-column-type="string"] { font-size: 24px }',
};
for (const [name, css] of Object.entries(COLUMN_RULES)) {
  test(`T-CF-03 a late column rule re-decides its cells: ${name}`, async ({ page }) => {
    await open(page, { red: "start", text: "medium text" });
    await expect(fitting(page, "start").first()).toBeAttached();
    await expect(fitting(page, "pinned").first()).toBeAttached();
    await page.addStyleTag({ content: css });
    expect(await escapingAfter(page, DARK)).toEqual([]);
    // And back: the cells drop their clip again.
    await escapingAfter(page, "() => { delete document.documentElement.dataset.dark; }");
    await expect(fitting(page, "start").first()).toBeAttached();
    await expect(fitting(page, "pinned").first()).toBeAttached();
  });
}

test("T-CF-04 a rule for odd rows that is there from the start", async ({ page }) => {
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent =
        '[data-bmesh-row-parity="odd"] .bmesh-cell[data-bmesh-column-id="start"] { font-size: 24px }';
      document.head.append(style);
    });
  });
  await open(page, { red: "start", text: "medium text" });
  expect(await escapingAfter(page, "() => {}")).toEqual([]);
});

/** Before the page loads: adds `css`, and fills `window.firstRows` before the first rows are painted. */
const watchFirstRows = (page: Page, css: string) =>
  page.addInitScript((source) => {
    const inRow = (element: Element) => element.closest(".bmesh-viewport [data-bmesh-row-id]");
    let reads = 0;
    let rewritten = 0;
    const original = window.getComputedStyle;
    window.getComputedStyle = (element, pseudo) => {
      if (inRow(element)) reads += 1;
      return original.call(window, element, pseudo);
    };
    // At once, and not when the document is parsed: the rows may be there by then (Firefox).
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(source);
    document.adoptedStyleSheets = [sheet];
    const writes = new MutationObserver((records) => {
      rewritten += records.filter((record) => inRow(record.target as Element)).length;
    });
    writes.observe(document, { subtree: true, attributeFilter: ["data-bmesh-fits"] });
    const rows = new MutationObserver(() => {
      const cell = document.querySelector(".bmesh-viewport [data-bmesh-row-id] .bmesh-cell");
      if (cell === null) return;
      rows.disconnect();
      const readsInCommit = reads;
      // Younger than the observer of the grid, so it is called after it: after the layout of the
      // frame that brings the rows, and before its paint.
      new ResizeObserver(([entry], observer) => {
        if (entry!.contentRect.width === 0) return; // hidden
        observer.disconnect();
        const fitting = document.querySelectorAll<HTMLElement>(
          ".bmesh-viewport [data-bmesh-row-id] .bmesh-cell[data-bmesh-fits]",
        );
        window.firstRows = {
          reads: readsInCommit,
          rewritten,
          fitting: [...new Set([...fitting].map((each) => each.dataset.bmeshColumnId!))].sort(),
          escaping: window.clip.escaping(),
        };
      }).observe(cell);
    });
    rows.observe(document, { subtree: true, childList: true });
  }, css);
const firstRowsOf = async (page: Page): Promise<FirstRows> =>
  (await page.waitForFunction(() => window.firstRows)).jsonValue() as Promise<FirstRows>;
const ALL_COLUMNS = ["center", "end", "gap1", "gap2", "gap3", "pinned", "start"];

/** Rules that are there from the start and match the cells of real rows only, not the probe cells. */
const REAL_ROW_RULES: Readonly<Record<string, string>> = {
  "font size": `.bmesh-row-positioner ${START} { font-size: 24px }`,
  padding: `[data-bmesh-row-id] ${START} { padding-inline: 30px }`,
  "generated content": `.bmesh-row-positioner ${START}::before { content: "and more text " }`,
};
for (const [name, css] of Object.entries(REAL_ROW_RULES)) {
  test(`T-CF-10 a rule for real rows only is seen before the first paint: ${name}`, async ({
    page,
  }) => {
    await watchFirstRows(page, css);
    await open(page, { red: "start", text: "medium text" });
    const others = ALL_COLUMNS.filter((id) => id !== "start");
    expect((await firstRowsOf(page)).fitting).toEqual(others);
    expect(await escapingAfter(page, "() => {}")).toEqual([]);
    await expect(fitting(page, "start")).toHaveCount(0);
  });
}

test("T-CF-11 the first rows come in with the answer: nothing is read from them or written again", async ({
  page,
}) => {
  await watchFirstRows(page, "");
  await open(page, { red: "start", text: "medium text" });
  expect(await firstRowsOf(page)).toEqual({
    reads: 0,
    rewritten: 0,
    fitting: ALL_COLUMNS,
    escaping: [],
  });
});

const HIDE = '() => { document.getElementById("app").style.display = "none"; }';
const SHOW = '() => { document.getElementById("app").style.display = "flex"; }';
const LATE_FONT = `async () => {
  const face = new FontFace("LateFont", 'local("Arial"), local("Liberation Sans"), local("DejaVu Sans")', { sizeAdjust: "250%" });
  document.fonts.add(await face.load());
}`;
interface BeforeRows {
  readonly css?: string;
  readonly query?: Record<string, string>;
  /** Runs while the first rows are on their way. */
  readonly act?: string;
  /** Runs when they are in the document. */
  readonly after?: string;
  /** The line is higher than the row: every cell clips. */
  readonly tall?: boolean;
}
/** What may happen between the first commit and the first rows, and after they were answered. */
const BEFORE_ROWS: Readonly<Record<string, BeforeRows>> = {
  nothing: {},
  "StrictMode mounts twice": { query: { strict: "1" } },
  "right to left": { query: { dir: "rtl" } },
  "cells that React owns": { query: { mixed: "1" } },
  "a rule for the first cell of a pane": { css: ".bmesh-cell:first-child { font-size: 20px }" },
  "a rule for a column type": {
    css: '.bmesh-cell[data-bmesh-column-type="string"] { font-size: 20px }',
  },
  "a rule for the place of the main pane": {
    css: ".bmesh-row > :nth-child(2) .bmesh-cell { font-size: 20px }",
  },
  "a class on a row": {
    css: ".big { font-size: 40px }",
    act: '(clip) => clip.api.highlight(["1"], "big")',
  },
  "a selected row": {
    css: ".bmesh-row-selected .bmesh-cell { font-size: 20px }",
    act: '(clip) => clip.api.selectRows(["1"], { replace: true })',
  },
  "a theme": { css: `[data-dark] ${START} { font-size: 20px }`, act: DARK },
  "a density": {
    act: '() => { document.getElementById("app").dataset.bmeshDensity = "comfortable"; }',
  },
  "a row height": { tall: true, act: "(clip) => clip.api.setViewport({ rowHeight: 14 })" },
  "a column width": { act: '(clip) => clip.api.setColumnWidth("start", 45)' },
  "a pinned column": {
    css: ".bmesh-pane-end .bmesh-cell { font-size: 20px }",
    act: '(clip) => clip.api.setColumnPinning("start", "end")',
  },
  "an unpinned column": {
    css: ".bmesh-row-main .bmesh-cell { font-size: 20px }",
    act: '(clip) => clip.api.setColumnPinning("pinned", undefined)',
  },
  "another adapter": { act: `(clip) => clip.swapAdapter(${JSON.stringify(LONG)})` },
  "a late font": { tall: true, act: LATE_FONT },
  "a grid that is hidden while its rows come": { act: HIDE, after: SHOW },
};
for (const [name, { css = "", query = {}, act, after, tall }] of Object.entries(BEFORE_ROWS)) {
  for (const [kind, realOnly] of [
    ["", ""],
    [", and a rule for real rows only", `.bmesh-row-positioner ${START} { font-size: 20px }`],
  ] as const) {
    test(`T-CF-13 no text of the first rows leaves its cell: ${name}${kind}`, async ({ page }) => {
      await watchFirstRows(page, css + realOnly);
      const params = new URLSearchParams({
        red: "start",
        text: "medium text",
        hold: "1",
        ...query,
      });
      await page.goto(`/tests/fixtures/cell-clip.html?${params.toString()}`);
      // The header is there, and two frames later the probes have their sizes too.
      await expect(page.locator('[role="columnheader"]').first()).toBeAttached();
      await escapingAfter(page, "() => {}");
      await expect(page.locator(".bmesh-viewport [data-bmesh-row-id]")).toHaveCount(0);
      // In one go: the grid has no frame between the change and the answer.
      await page.evaluate(async (source) => {
        await (new Function("clip", `return (${source})(clip)`) as (clip: ClipPage) => unknown)(
          window.clip,
        );
        window.clip.release();
      }, act ?? "() => {}");
      await expect(page.locator(".bmesh-viewport [data-bmesh-row-id]").first()).toBeAttached();
      if (after !== undefined) await escapingAfter(page, after);
      const { escaping, fitting } = await firstRowsOf(page);
      expect(escaping).toEqual([]);
      // Not clipped for want of an answer: these are far narrower than their columns.
      if (!tall) expect(fitting).toContain("gap1");
      if (realOnly) expect(fitting).not.toContain("start");
      expect(await page.evaluate(() => window.clip.escaping())).toEqual([]);
    });
  }
}

test("T-CF-05 a column that is pinned later is measured in its pane", async ({ page }) => {
  await open(page, { red: "start", text: "medium text" });
  await page.addStyleTag({ content: ".bmesh-pane-end .bmesh-cell { font-size: 24px }" });
  expect(await escapingAfter(page, '(clip) => clip.api.setColumnPinning("start", "end")')).toEqual(
    [],
  );
  await expect(
    page.locator(`.bmesh-row[data-bmesh-row-id] .bmesh-pane-end ${START}`).first(),
  ).toBeAttached();
  await expect(page.locator(`.bmesh-pane-end ${START}${FITS}`)).toHaveCount(0);
});

test("T-CF-06 page zoom and a zoomed grid", async ({ page }) => {
  await open(page, { red: "start", text: "medium text" });
  for (const zoom of ["1.5", "0.8"]) {
    expect(await escapingAfter(page, `() => { document.body.style.zoom = "${zoom}"; }`)).toEqual(
      [],
    );
  }
});

/** States of one row or cell: static CSS keeps the clip while they apply. */
test("T-CF-07 focused, range-selected and hovered cells keep their clip", async ({ page }) => {
  await open(page, { red: "start", text: "medium text" });
  await page.addStyleTag({
    content: [
      ".bmesh-row:hover .bmesh-cell",
      ".bmesh-cell:hover",
      ".bmesh-row:focus-within .bmesh-cell",
      ".bmesh-cell-focused",
      ".bmesh-cell-range-selected",
    ]
      .map((selector) => `${selector} { font-size: 24px }`)
      .join("\n"),
  });
  const cells = page.locator(`.bmesh-row[data-bmesh-row-id] ${START}`);
  await cells.nth(2).hover();
  await expect(cells.nth(2)).toHaveCSS("font-size", "24px");
  expect(await escapingAfter(page, "() => {}")).toEqual([]);
  await cells.nth(3).click();
  await page.mouse.move(0, 0);
  await expect(cells.nth(3)).toHaveCSS("font-size", "24px");
  expect(await escapingAfter(page, "() => {}")).toEqual([]);
  await page.keyboard.press("Shift+ArrowDown");
  await expect(cells.nth(4)).toHaveCSS("font-size", "24px");
  expect(await escapingAfter(page, "() => {}")).toEqual([]);
});

/**
 * A pane of text columns clones its cells from a template; a pane with an app renderer leaves them to
 * React. Rows that enter after a late rule must be right in both.
 */
for (const mixed of [undefined, "1"] as const) {
  const kind = mixed === undefined ? "all-text pane" : "mixed pane";
  test(`T-CF-08 ${kind}: rows that enter after a late rule keep their clip`, async ({ page }) => {
    await open(page, { red: "start", text: "medium text", ...(mixed ? { mixed } : {}) });
    expect((await page.locator(".bmesh-viewport b").count()) > 0).toBe(mixed === "1");
    await expect(fitting(page, "start").first()).toBeAttached();
    await page.addStyleTag({ content: `[data-dark] ${START} { font-size: 24px }` });
    expect(await escapingAfter(page, DARK)).toEqual([]);
    await expect(fitting(page, "start")).toHaveCount(0);
    const scroll = '() => { document.querySelector(".bmesh-viewport").scrollTop = 32 * 25; }';
    expect(await escapingAfter(page, scroll)).toEqual([]);
    await expect(page.locator('.bmesh-viewport [data-bmesh-row-id="30"]')).toBeAttached();
    expect(await escapingAfter(page, "() => {}")).toEqual([]);
    await expect(fitting(page, "start")).toHaveCount(0);
    await expect(fitting(page, "gap1").first()).toBeAttached();
    // Selected rows, in both paths.
    await page.addStyleTag({ content: ".bmesh-row-selected .bmesh-cell { font-size: 40px }" });
    const select = '(clip) => clip.api.selectRows(["26", "27"], { replace: true })';
    expect(await escapingAfter(page, select)).toEqual([]);
  });
}
