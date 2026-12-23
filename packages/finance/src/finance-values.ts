import { resolveFinanceMessage, type FinanceI18nOptions } from "./progress/messages";
import type { FinanceTone } from "./tones";

export interface StatusValueConfig {
  tone: FinanceTone;
  label: string;
}

export type StatusValues = Readonly<Record<string, StatusValueConfig>>;

export interface ResolvedStatus {
  kind: "known" | "unknown" | "empty";
  tone: FinanceTone;
  text: string;
  ariaLabel: string;
}

export const resolveStatus = (
  value: unknown,
  values: StatusValues,
  i18n: FinanceI18nOptions = {},
): ResolvedStatus => {
  if (value == null) {
    return {
      kind: "empty",
      tone: "neutral",
      text: "",
      ariaLabel: resolveFinanceMessage("finance.value.none", i18n),
    };
  }
  const key = String(value);
  // Its own keys only: a value such as "constructor" is no status.
  const match = Object.hasOwn(values, key) ? values[key] : undefined;
  if (match) {
    return { kind: "known", tone: match.tone, text: match.label, ariaLabel: match.label };
  }
  return { kind: "unknown", tone: "neutral", text: key, ariaLabel: key };
};

export type DeltaDirection = "up" | "down" | "none";

export interface ResolveDeltaOptions extends FinanceI18nOptions {
  invert?: boolean;
  tone?: FinanceTone;
  /**
   * Override the display string used for both the visible text and the aria-label (e.g. a
   * currency-formatted value). Only applied to finite values; empty/non-finite stay "No value".
   */
  display?: string;
}

export interface ResolvedDelta {
  kind: "value" | "empty";
  tone: FinanceTone;
  direction: DeltaDirection;
  text: string;
  ariaLabel: string;
}

export const resolveDelta = (value: unknown, options: ResolveDeltaOptions = {}): ResolvedDelta => {
  // Number.isFinite rejects NaN and ±Infinity, so a non-finite number is treated as no value
  // rather than rendering a bogus "Infinity" delta.
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return {
      kind: "empty",
      tone: "neutral",
      direction: "none",
      text: "",
      ariaLabel: resolveFinanceMessage("finance.value.none", options),
    };
  }
  // Object.is(-0, 0) is false, so normalize -0 before sign checks.
  const normalized = Object.is(value, -0) ? 0 : value;
  let direction: DeltaDirection;
  let signTone: FinanceTone;
  if (normalized > 0) {
    direction = "up";
    signTone = options.invert === true ? "danger" : "success";
  } else if (normalized < 0) {
    direction = "down";
    signTone = options.invert === true ? "success" : "danger";
  } else {
    direction = "none";
    signTone = "neutral";
  }
  const tone = options.tone ?? signTone;
  // A caller-supplied display string (e.g. currency-formatted) drives both the visible text and the
  // aria-label so the badge, screen-reader announcement, and exported value never diverge.
  const text = options.display ?? String(normalized);
  const ariaLabel = resolveFinanceMessage(
    direction === "up"
      ? "finance.delta.up"
      : direction === "down"
        ? "finance.delta.down"
        : "finance.delta.none",
    options,
    { text },
  );
  return { kind: "value", tone, direction, text, ariaLabel };
};

export interface ResolvedConfidence {
  kind: "value" | "unknown";
  value: number;
  text: string;
  ariaLabel: string;
}

export const resolveConfidence = (
  value: unknown,
  i18n: FinanceI18nOptions = {},
): ResolvedConfidence => {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return {
      kind: "unknown",
      value: 0,
      text: "",
      ariaLabel: resolveFinanceMessage("finance.confidence.unknown", i18n),
    };
  }
  const clamped = Math.min(1, Math.max(0, value));
  const percent = Math.round(clamped * 100);
  return {
    kind: "value",
    value: clamped,
    text: `${percent}%`,
    ariaLabel: resolveFinanceMessage("finance.confidence.label", i18n, {
      percent: String(percent),
    }),
  };
};
