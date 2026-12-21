/** Tone classes shared by the bars and their legends. Colours live in `@bmesh/themes/finance.css`. */
export type BarTone = "strong" | "soft" | "muted" | "empty";

export const barToneClassName = (tone: BarTone): string => `bmesh-cell-finance-bar-${tone}`;
