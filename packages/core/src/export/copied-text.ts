/** The text of copied cells, and the way back: `parsePasteGrid` reads what `cellCopy` wrote unchanged. */

/**
 * Put on the clipboard next to the text, where the browser carries it: this text is a copy of a grid. Other
 * programs do not see it, and replace it together with the text.
 */
export const COPIED_TYPE = "application/x-bmesh-cells";

/** Is what is pasted the copy of a grid? For `parsePasteGrid(text, { copied })`. */
export const isCopiedCells = (data: Pick<DataTransfer, "getData"> | null | undefined): boolean =>
  !!data?.getData(COPIED_TYPE);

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

/** Every line a row and every tab a cell. */
const splitPlain = (text: string): string[][] =>
  text
    .replaceAll("\r", "")
    .split("\n")
    .map((line) => line.split("\t"));

/** A quoted cell may have tabs and line ends of its own. */
const splitQuoted = (text: string): { rows: string[][]; isSheet: boolean } => {
  const rows: string[][] = [[]];
  // A sheet ends its rows with CR LF, and the lines inside a cell with LF alone.
  let isSheet = text.includes("\r\n");
  // A quoted cell, when a tab, a line end or the end follows it; else everything up to one of these.
  const cells = /("(?:[^"]|"")*"(?=\t|\r?\n|\r?$)|[^\t\n]*)(\t|\n|\r\n|$)/gy;
  for (;;) {
    const match = cells.exec(text);
    if (!match) break;
    const [, cell = "", end] = match;
    const isQuoted = cell.startsWith('"') && cell.endsWith('"') && cell.length > 1;
    if (isQuoted && /[\t\r]/.test(cell)) isSheet = false;
    if (end === "\n" && !cell.endsWith("\r")) isSheet = false;
    rows.at(-1)!.push(isQuoted ? cell : cell.replaceAll("\r", ""));
    if (end === "") break;
    if (end !== "\t") rows.push([]);
  }
  return { rows, isSheet };
};

const isTable = (rows: readonly (readonly string[])[]): boolean => {
  let last = rows.length;
  while (last > 0 && rows[last - 1]!.every((cell) => cell === "")) last -= 1;
  return rows.slice(0, last).every((row) => row.length === rows[0]!.length);
};

/**
 * The rows and cells of copied text. In the copy of a grid (`isOwn`) a quoted cell may have tabs and line ends
 * of its own. In other text a cell can start with a quote by itself (`"5 inch`) and a later one end with one
 * (`7"`): there they are one cell only when it is certain, because the lines are what a sheet writes, or make
 * a table that they do not make otherwise. In doubt each line stays a row.
 */
export const splitCopied = (text: string, isOwn = false): string[][] => {
  const { rows, isSheet } = splitQuoted(text);
  if (isOwn || !rows.some((row) => row.some((cell) => /[\t\r\n]/.test(cell)))) return rows;
  const plain = splitPlain(text);
  return isSheet || (isTable(rows) && !isTable(plain)) ? rows : plain;
};
