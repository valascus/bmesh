/**
 * The text of a CSV file as `session.paste` reads it with `{ copied: true }`: cells between tabs, those with a
 * tab, a quote or a line end quoted. The separator is a semicolon when the first line has one outside quotes,
 * else a comma.
 *
 * `copied` reads amounts with a point as the decimal separator. A file that a sheet wrote in a language with a
 * decimal comma has semicolons: paste that one without `copied`, and its amounts are read in the grid's locale.
 */
export const csvToPaste = (csv: string): string => {
  const text = csv.replace(/^\uFEFF/, "");
  const [head = ""] = text.replace(/"(?:[^"]|"")*"/g, "").split(/[\r\n]/, 1);
  const separator = head.includes(";") ? ";" : ",";
  const cells = new RegExp(
    `("(?:[^"]|"")*"|[^${separator}\\r\\n]*)(${separator}|\\r\\n|\\r|\\n|$)`,
    "gy",
  );
  let out = "";
  for (const [, cell = "", end = ""] of text.matchAll(cells)) {
    const value = /^".*"$/s.test(cell) ? cell.slice(1, -1).replaceAll('""', '"') : cell;
    out += /["\t\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
    if (end === "") break;
    out += end === separator ? "\t" : "\n";
  }
  return out;
};
