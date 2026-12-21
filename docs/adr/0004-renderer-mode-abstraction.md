# Renderer mode abstraction

Status: Superseded by [ADR-0019](0019-virtualizer-render-layer-and-composition.md) (2026-12-21). The `Renderer` and `RowSizingStrategy` interfaces below were never implemented; the Virtualizer and geometry API replaced them (master plan D-34). Kept for the record.

`@bmesh/core` exposes a `Renderer` interface and parameterizes layout math over a `RowSizingStrategy`. MVP ships a single implementation in `@bmesh/react`: `FixedHeightDomRenderer` (configurable `rowHeight`, DOM with aggressive row recycling, horizontal column virtualization always on, sticky header, left/right pinned columns). The core does not assume fixed height anywhere; it asks the strategy for row tops/heights. The shell's DOM-mutation code is behind the renderer interface. Future modes — `MeasuredHeightDomRenderer` for variable-height content, `CanvasRenderer` for extreme density — can be added without changing the core.

We accepted the abstraction cost (a vtable indirection per render path and stricter discipline about where DOM assumptions live) because a future reader looking at MVP — which ships only fixed-height DOM — will otherwise wonder why this layer exists. The answer: it's the seam that lets variable-height and canvas rendering ship as additions, not rewrites. Retrofitting it later would mean rewriting layout math and every render path.

## Considered Options

- Hard-code fixed-height DOM rendering — rejected; variable-height and canvas would be major version rewrites.
- Variable-height-default with measurement (TanStack-style) — rejected for MVP; scrollbar math collapses on million-row datasets when totals depend on measurement.
- Canvas rendering from day 1 — rejected; kills accessibility, browser-find, easy custom renderers, and devtools inspection.
