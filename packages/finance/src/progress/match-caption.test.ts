import { describe, expect, it } from "vitest";
import { matchCaption } from "./match-caption";
import { financeProgressMessages } from "./messages";

describe("T-SUM-03: caption rules and states", () => {
  it("formats the figure with untagged before tagged", () => {
    const result = matchCaption({ auto: 800, manual: 148, tagged: 40, untagged: 12, total: 1000 });
    // matched = 948 / 1000 = 94.8 -> 94
    expect(result.caption).toBe("94% matched · 12 untagged · 40 tagged");
    expect(
      matchCaption({ auto: 90, manual: 7, tagged: 40, untagged: 12, total: 149 }).caption,
    ).toBe("65% matched · 12 untagged · 40 tagged");
    expect(
      matchCaption({ auto: 485, manual: 0, tagged: 0, untagged: 15, total: 500 }).caption,
    ).toBe("97% matched · 15 untagged");
  });

  it("floors the percent in integers (29 of 100 is 29, not 28)", () => {
    expect(matchCaption({ auto: 29, manual: 0, tagged: 0, total: 100 }).percent).toBe(29);
    expect(matchCaption({ auto: 57, manual: 0, tagged: 0, total: 100 }).percent).toBe(57);
    expect(matchCaption({ auto: 1, manual: 0, tagged: 0, total: 3 }).percent).toBe(33);
  });

  it("omits zero suffixes and locale-formats the numbers", () => {
    expect(matchCaption({ auto: 10, manual: 0, tagged: 0, untagged: 0, total: 10 }).caption).toBe(
      "100% matched",
    );
    expect(matchCaption({ auto: 0, manual: 0, tagged: 5, untagged: 0, total: 5 }).caption).toBe(
      "0% matched · 5 tagged",
    );
    expect(
      matchCaption({ auto: 0, manual: 0, tagged: 0, untagged: 12345, total: 12345 }).caption,
    ).toBe("0% matched · 12,345 untagged");
    expect(
      matchCaption({ auto: 0, manual: 0, tagged: 0, total: 12345 }, { locale: "de" }).caption,
    ).toBe("0% matched · 12.345 untagged");
  });

  it("defaults untagged to the remainder", () => {
    expect(matchCaption({ auto: 6, manual: 2, tagged: 1, total: 12 }).caption).toBe(
      "66% matched · 3 untagged · 1 tagged",
    );
  });

  it("renders the state captions, with no figure", () => {
    const states = {
      preparing: "Preparing…",
      failed: "Couldn’t be prepared",
      missing: "Not prepared",
      noCheckpoint: "No period-end checkpoint",
    } as const;
    for (const [position, caption] of Object.entries(states)) {
      const result = matchCaption({
        auto: 1,
        manual: 1,
        tagged: 1,
        total: 3,
        position: position as keyof typeof states,
      });
      expect(result.caption).toBe(caption);
      expect(result.sortValue).toBeNull();
      expect(result.percent).toBeNull();
      expect(result.kind).toBe(position);
    }
  });

  it("renders the empty-period caption for total 0 (after the state check)", () => {
    expect(matchCaption({ auto: 0, manual: 0, tagged: 0, total: 0 })).toMatchObject({
      kind: "empty",
      caption: "No items in the period",
      sortValue: null,
    });
    expect(
      matchCaption({ auto: 0, manual: 0, tagged: 0, total: 0, position: "preparing" }).caption,
    ).toBe("Preparing…");
  });

  it("resolves through the message catalog (override, CLDR plural variants)", () => {
    const messages = {
      "finance.match.matched": "{percent} % abgeglichen",
      "finance.match.untagged": { one: "{count} offen", other: "{count} offene" },
    };
    expect(
      matchCaption({ auto: 1, manual: 0, tagged: 0, untagged: 1, total: 2 }, { messages }).caption,
    ).toBe("50 % abgeglichen · 1 offen");
    expect(
      matchCaption({ auto: 1, manual: 0, tagged: 0, untagged: 2, total: 3 }, { messages }).caption,
    ).toBe("33 % abgeglichen · 2 offene");
    expect(Object.keys(financeProgressMessages).every((key) => key.startsWith("finance."))).toBe(
      true,
    );
  });
});

describe("T-SUM-04: the >99% rule", () => {
  it("shows >99% when 99 <= pct < 100 and matched < total", () => {
    expect(
      matchCaption({ auto: 3998, manual: 0, tagged: 0, untagged: 2, total: 4000 }).caption,
    ).toBe(">99% matched · 2 untagged");
    expect(matchCaption({ auto: 990, manual: 0, tagged: 0, total: 1000 }).caption).toBe(
      ">99% matched · 10 untagged",
    );
    expect(matchCaption({ auto: 99999, manual: 0, tagged: 0, total: 100000 }).caption).toBe(
      ">99% matched · 1 untagged",
    );
  });

  it("shows 98% below the threshold, and 100% only when matched = total", () => {
    expect(matchCaption({ auto: 989, manual: 0, tagged: 0, total: 1000 }).caption).toBe(
      "98% matched · 11 untagged",
    );
    expect(matchCaption({ auto: 900, manual: 100, tagged: 0, total: 1000 }).caption).toBe(
      "100% matched",
    );
  });

  it("OD-7 default A: tagged items are not matched, so a fully-tagged remainder blocks 100%", () => {
    const result = matchCaption({ auto: 90, manual: 9, tagged: 1, total: 100 });
    expect(result.caption).toBe(">99% matched · 1 tagged");
    expect(matchCaption({ auto: 99, manual: 0, tagged: 1, total: 100 }).caption).toBe(
      ">99% matched · 1 tagged",
    );
  });

  it("countTaggedAsMatched is a config change: tagged then counts toward matched", () => {
    const counts = { auto: 90, manual: 5, tagged: 5, total: 100 } as const;
    expect(matchCaption(counts).caption).toBe("95% matched · 5 tagged");
    const counted = matchCaption(counts, { countTaggedAsMatched: true });
    expect(counted.caption).toBe("100% matched · 5 tagged");
    expect(counted.sortValue).toBe(100);
    expect(matchCaption({ ...counts, auto: 89 }, { countTaggedAsMatched: true }).caption).toBe(
      ">99% matched · 1 untagged · 5 tagged",
    );
  });
});

describe("T-SUM-05: the figure for sort, filter and export", () => {
  it("sortValue is the exact un-floored percent; exportValue and searchText are the caption", () => {
    const result = matchCaption({ auto: 1, manual: 1, tagged: 0, total: 3 });
    expect(result.sortValue).toBeCloseTo(66.6666667, 6);
    expect(result.percent).toBe(66);
    expect(result.exportValue).toBe(result.caption);
    expect(result.searchText).toBe(result.caption);
    expect(matchCaption({ auto: 3998, manual: 0, tagged: 0, total: 4000 }).sortValue).toBe(99.95);
  });

  it("sortValue is exact where the caption floors or says >99%", () => {
    const almost = matchCaption({ auto: 99999, manual: 0, tagged: 0, total: 100000 });
    expect(almost.caption.startsWith(">99%")).toBe(true);
    expect(almost.sortValue).toBe(99.999);
  });

  it("is null (excluded from a range filter) with no figure: states and empty period", () => {
    expect(matchCaption({ auto: 0, manual: 0, tagged: 0, total: 0 }).sortValue).toBeNull();
    expect(
      matchCaption({ auto: 1, manual: 0, tagged: 0, total: 1, position: "failed" }).sortValue,
    ).toBeNull();
    // exportValue still carries the words for those rows.
    expect(matchCaption({ auto: 0, manual: 0, tagged: 0, total: 0 }).exportValue).toBe(
      "No items in the period",
    );
  });
});
