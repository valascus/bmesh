import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SegmentBar } from "./segment-bar";

afterEach(() => cleanup());

const bar = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-bmesh-finance-bar]");
const part = (container: HTMLElement, key: string) =>
  container.querySelector<HTMLElement>(`[data-bmesh-finance-part="${key}"]`);

describe("T-SUM-02: SegmentBar parts and the minimum width", () => {
  it("is 4 x 80 px, aria-hidden, with auto/manual/tagged parts whose flex-grow is the count", () => {
    const { container } = render(<SegmentBar auto={50} manual={30} tagged={10} total={100} />);
    const root = bar(container);
    expect(root?.getAttribute("aria-hidden")).toBe("true");
    expect(root?.style.inlineSize).toBe("80px");
    expect(root?.style.blockSize).toBe("4px");
    expect(part(container, "auto")?.style.flexGrow).toBe("50");
    expect(part(container, "manual")?.style.flexGrow).toBe("30");
    expect(part(container, "tagged")?.style.flexGrow).toBe("10");
  });

  it("draws the untagged remainder as the track, with flex-grow = remainder", () => {
    const { container } = render(<SegmentBar auto={50} manual={0} tagged={0} total={80} />);
    const track = part(container, "untagged");
    expect(track?.style.flexGrow).toBe("30");
    expect(track?.className).toContain("bmesh-cell-finance-bar-track");
  });

  it("gives non-zero parts a 2 px minimum width and skips zero parts", () => {
    const { container } = render(<SegmentBar auto={1} manual={0} tagged={1} total={100000} />);
    expect(part(container, "auto")?.style.minInlineSize).toBe("2px");
    expect(part(container, "tagged")?.style.minInlineSize).toBe("2px");
    expect(part(container, "manual")).toBeNull();
  });

  it("omits the track when fully tiled and draws nothing for an empty period", () => {
    const full = render(<SegmentBar auto={6} manual={2} tagged={2} total={10} />);
    expect(part(full.container, "untagged")).toBeNull();
    cleanup();
    const empty = render(<SegmentBar auto={0} manual={0} tagged={0} total={0} />);
    expect(bar(empty.container)).toBeNull();
  });

  it("uses the 160 px wide variant and reports an overflow diagnostic once", () => {
    const onDiagnostic = vi.fn();
    const { container } = render(
      <SegmentBar auto={8} manual={4} tagged={0} total={10} wide onDiagnostic={onDiagnostic} />,
    );
    expect(bar(container)?.style.inlineSize).toBe("160px");
    expect(onDiagnostic).toHaveBeenCalledTimes(1);
    expect(onDiagnostic.mock.calls[0]?.[0]).toMatchObject({
      code: "finance-segment-bar-overflow",
      sum: 12,
      total: 10,
    });
    // Scaled to the bar: parts keep their relative flex-grow, no track.
    expect(part(container, "untagged")).toBeNull();
  });
});
