/** The samples of a CPU profile added up by the part of the page they belong to, for mount-trace.mjs. */
import { existsSync, readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { basename, join } from "node:path";

/** Asked from the innermost function of a sample outwards; the first that knows its file decides. */
const PARTS = [
  [/@base-ui\/react\/.*\/(menu|menubar)\//, "Header: menus of Base UI"],
  [
    /base-ui\/src\/(column-menu|column-insert|column-header|column-filter|use-header)/,
    "Header: BMesh menus",
  ],
  [/components\/header|column-ui\//, "Header: cells"],
  [/@base-ui\/react\/.*\/popover\//, "Toolbar and page menus: popovers of Base UI"],
  [
    /items-workbench\/(filters|customise|views-menu|popup)|base-ui\/src\/|toolbar/,
    "Toolbar and page menus",
  ],
  [/@base-ui|floating-ui/, "Base UI, shared by menus and popovers"],
  [/totals-footer|aggregates|totals/, "Totals"],
  [/selection-column|checkbox/, "Checkbox column"],
  [/packages\/finance|custom-cell|cells\/|actions-cell/, "Component cells"],
  [/packages\/editing|items-workbench\/editing/, "Editing and drafts"],
  [/view-state|page-view/, "Views"],
  [/bulk-bar|selection-summary/, "Bulk bar"],
  [/cell-fit|cell-template/, "Body: text fit"],
  [/components\/(viewport|body)|react\/src\/rendering|geometry/, "Body: rows, cells, size"],
  [/hooks\/use-grid-api|hooks\/grid-options/, "Grid hook"],
  [/packages\/(core|adapter-kit)/, "Core"],
  [/items-workbench/, "Page"],
  [/packages\//, "Other parts of the library"],
];
/** Not part of opening the page. */
const LEAVE_OUT = /^(\(idle\)|\(program\)|unmount|createItemsServer|\(root\))$/;

export const partsOf = (profile, mounts, dir) => {
  const maps = new Map();
  const sourceOf = ({ url, lineNumber, columnNumber }) => {
    const file = join(dir, "assets", basename(url.split(/[?#]/)[0]) + ".map");
    if (!maps.has(file)) {
      maps.set(
        file,
        url && existsSync(file) ? new SourceMap(JSON.parse(readFileSync(file, "utf8"))) : null,
      );
    }
    return maps.get(file)?.findEntry(lineNumber, columnNumber)?.originalSource ?? "";
  };
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const known = new Map();
  const partOf = (id) => {
    if (!known.has(id)) {
      let part;
      let isOut = false;
      let isCommit = false;
      const { functionName } = nodes.get(id).callFrame;
      for (let n = id; n !== undefined; n = parent.get(n)) {
        const { callFrame } = nodes.get(n);
        isOut ||= callFrame.functionName !== "(root)" && LEAVE_OUT.test(callFrame.functionName);
        isCommit ||= callFrame.functionName.startsWith("commitRoot");
        const source = sourceOf(callFrame);
        part ??= PARTS.find(([file]) => file.test(source))?.[1];
      }
      part ??=
        functionName === "(garbage collector)"
          ? "Garbage collection"
          : isCommit
            ? "React: commit"
            : "React: render, elements";
      known.set(id, isOut ? undefined : part);
    }
    return known.get(id);
  };
  const total = new Map();
  profile.samples.forEach((id, s) => {
    const part = partOf(id);
    if (part) total.set(part, (total.get(part) ?? 0) + profile.timeDeltas[s] / 1000 / mounts);
  });
  return [...total].sort((a, b) => b[1] - a[1]);
};
