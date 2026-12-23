/** The text of copied cells, and the way back: `parsePasteGrid` reads what `cellCopy` wrote unchanged. */

/** A quote that the formula guard put in front, or that a value had there itself. */
const GUARDED = /^'+[=+\-@\t\r]/;

/**
 * One cell of copied text. `text` went through the formula guard; a value that looks guarded already gets
 * one more quote, or its own would be taken for the guard's. Quoted only when it has to be: a sheet and a
 * text field show the others as they are.
 */
export const copiedCell = (text: string, value: unknown): string => {
  const safe = text === value && GUARDED.test(text) ? `'${text}` : text;
  return /[\t\r\n]|^"/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** The value that {@link copiedCell} wrote, or a sheet: without its quotes and the formula guard. */
export const pastedCell = (cell: string): string => {
  const inner = /^"([\s\S]*)"$/.exec(cell)?.[1];
  // A sheet copies `"a"` as it is: only what had to be quoted was.
  const text =
    inner !== undefined && /[\t\r\n]|""/.test(inner) ? inner.replaceAll('""', '"') : cell;
  return GUARDED.test(text) ? text.slice(1) : text;
};

/** The rows and cells of copied text. A quoted cell may have tabs and line ends of its own. */
export const splitCopied = (text: string): string[][] => {
  const rows: string[][] = [[]];
  // A quoted cell, when a tab, a line end or the end follows it; else everything up to one of these.
  const cells = /("(?:[^"]|"")*"(?=\t|\r?\n|\r?$)|[^\t\n]*)(\t|\n|\r\n|$)/gy;
  for (;;) {
    const match = cells.exec(text);
    if (!match) break;
    const [, cell = "", end] = match;
    const isQuoted = cell.startsWith('"') && cell.endsWith('"') && cell.length > 1;
    rows.at(-1)!.push(isQuoted ? cell : cell.replaceAll("\r", ""));
    if (end === "") break;
    if (end !== "\t") rows.push([]);
  }
  return rows;
};

let own: string | undefined;
const plain = (text: string): string => text.replaceAll("\r", "");
/** This page put `text` on the clipboard. */
export const noteCopied = (text: string): void => {
  own = plain(text);
};
/**
 * Is it the text that this page copied last? Then its amounts have a point as decimal separator, whatever
 * the locale says: `1.234` is not one thousand (DV-08-59).
 */
export const wasCopied = (text: string): boolean => own !== undefined && own === plain(text);
