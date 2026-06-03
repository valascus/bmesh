import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { examples, getExampleById } from "./examples/manifest";

const container = document.getElementById("app");
if (!container) throw new Error("#app not found");

// `?example=<id>` selects the focused example from the shared manifest (the single source of truth
// also consumed by the docs islands). The query param is orthogonal to the `#demo=` hash (owned by
// useUrlState), so url-state still works at e.g. `/?example=url-state#demo=...`. Unknown or missing
// ids fall back to the first manifest entry — the batteries example.
const params = new URLSearchParams(window.location.search);
const requested = params.get("example");
const fallback = examples[0];
if (!fallback) throw new Error("examples manifest is empty");
const selected = (requested ? getExampleById(requested) : undefined) ?? fallback;

createRoot(container).render(createElement(selected.component));
