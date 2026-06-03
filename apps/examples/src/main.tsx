import { createRoot } from "react-dom/client";
import { DEFAULT_EXAMPLE_KEY, resolveExample } from "./examples/registry";

const container = document.getElementById("app");
if (!container) throw new Error("#app not found");

// `?example=<key>` selects the focused example. The query param is orthogonal to the `#demo=` hash
// (owned by useUrlState), so url-state still works at e.g. `/?example=url-state#demo=...`.
const key = new URLSearchParams(window.location.search).get("example") ?? DEFAULT_EXAMPLE_KEY;
const Example = resolveExample(key);

createRoot(container).render(<Example />);
