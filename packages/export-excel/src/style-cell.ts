/** ExcelJS-compatible cell style subset (kept structural; no exceljs type import needed). */
export interface ExcelCellStyle {
  fill?: {
    type: "pattern";
    pattern: "solid";
    fgColor: { argb: string };
  };
}

const TONE_FILL: Readonly<Record<string, string>> = {
  success: "FFE6F4EA",
  danger: "FFFCE8E6",
  warning: "FFFEF7E0",
  info: "FFE8F0FE",
  neutral: "FFF1F3F4",
};

/** Default tone-token → ARGB fill. Returns undefined for tones outside the closed set. */
export const toneToFill = (tone: string): string | undefined => TONE_FILL[tone];

/**
 * Pure derivation of an ExcelJS cell style from class-name tokens. Phase-10-independent:
 * callers pass a resolved `tone` token; we never import the conditional-formatting deriver.
 */
export const styleCell = (classNames: { tone?: string }): ExcelCellStyle => {
  const argb = classNames.tone ? toneToFill(classNames.tone) : undefined;
  if (!argb) return {};
  return { fill: { type: "pattern", pattern: "solid", fgColor: { argb } } };
};
