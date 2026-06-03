import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { ExamplesNav } from "./examples/nav";
import { examples, getExampleById } from "./examples/manifest";
import "./examples/harness.css";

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

// The harness chrome: an accessible `<nav>` landmark (a top bar) listing every example above the
// single `<main>` that mounts the selected one. `#app` is a plain mount node (see index.html) so
// this is the only `<main>` on the page — the a11y/axe specs depend on exactly one main landmark.
createRoot(container).render(
  createElement(
    "div",
    { className: "examples-layout" },
    createElement(ExamplesNav, { examples, activeId: selected.id }),
    createElement("main", { className: "examples-main" }, createElement(selected.component)),
  ),
);
