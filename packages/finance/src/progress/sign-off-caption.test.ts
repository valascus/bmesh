import { describe, expect, it } from "vitest";
import { signOffCaption } from "./sign-off-caption";

const flow = { count: 3, done: 1, prepared: true, next: "Approver" };

describe("T-SUM-07: sign-off captions", () => {
  it("no workflow: no bar, null sort value", () => {
    const result = signOffCaption({ signOff: null });
    expect(result).toMatchObject({
      kind: "none",
      caption: "No sign-off workflow",
      steps: null,
      sortValue: null,
    });
  });

  it("returned wins over everything else, with an empty bar", () => {
    const result = signOffCaption({ signOff: { ...flow, returned: true } });
    expect(result.caption).toBe("Returned to preparer");
    expect(result.steps).toEqual({ count: 3, done: 0, current: null });
    expect(result.sortValue).toBe(0);
  });

  it("not prepared: Overdue when due < today, else Not started", () => {
    const state = { count: 3, done: 0, prepared: false };
    expect(signOffCaption({ signOff: state, due: "2026-12-15", today: "2026-12-21" }).caption).toBe(
      "Overdue",
    );
    expect(signOffCaption({ signOff: state, due: "2026-12-21", today: "2026-12-21" }).caption).toBe(
      "Not started",
    );
    expect(signOffCaption({ signOff: state, due: null, today: "2026-12-21" }).caption).toBe(
      "Not started",
    );
    expect(signOffCaption({ signOff: state }).caption).toBe("Not started");
  });

  it("not prepared: a server overdue flag wins over the clock", () => {
    const state = { count: 2, done: 0, prepared: false };
    expect(
      signOffCaption({ signOff: state, due: "2030-01-01", today: "2026-12-21", overdue: true })
        .caption,
    ).toBe("Overdue");
    expect(
      signOffCaption({ signOff: state, due: "2020-01-01", today: "2026-12-21", overdue: false })
        .caption,
    ).toBe("Not started");
  });

  it("the Overdue word is judged from an injected clock in the business time zone", () => {
    const state = { count: 2, done: 0, prepared: false };
    // 2026-12-21T23:30Z is already the 22nd in Tokyo, still the 21st in London.
    const now = Date.UTC(2026, 11, 21, 23, 30);
    expect(
      signOffCaption({
        signOff: state,
        due: "2026-12-21",
        clock: { now: () => now, timeZone: "Asia/Tokyo" },
      }).caption,
    ).toBe("Overdue");
    expect(
      signOffCaption({
        signOff: state,
        due: "2026-12-21",
        clock: { now: () => now, timeZone: "Europe/London" },
      }).caption,
    ).toBe("Not started");
  });

  it("in flight: Step n of N with the next step; complete drops the name", () => {
    const mid = signOffCaption({ signOff: flow });
    expect(mid.caption).toBe("Step 2 of 3 · Approver");
    expect(mid.steps).toEqual({ count: 3, done: 1, current: 1 });
    expect(mid.sortValue).toBeCloseTo(33.3333, 3);
    const complete = signOffCaption({
      signOff: { count: 3, done: 3, prepared: true, complete: true, next: "x" },
    });
    expect(complete.caption).toBe("Step 3 of 3");
    expect(complete.steps).toEqual({ count: 3, done: 3, current: null });
    expect(complete.sortValue).toBe(100);
    expect(signOffCaption({ signOff: { count: 3, done: 1, prepared: true } }).caption).toBe(
      "Step 2 of 3",
    );
  });

  it("export and search carry the caption; messages come from the catalog", () => {
    const result = signOffCaption(
      { signOff: flow },
      { messages: { "finance.signOff.stepNext": "Etapa {step} de {count} · {next}" } },
    );
    expect(result.caption).toBe("Etapa 2 de 3 · Approver");
    expect(result.exportValue).toBe(result.caption);
    expect(result.searchText).toBe(result.caption);
  });
});
