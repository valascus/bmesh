---
title: The internal entry
summary: What @bmesh/core/internal holds, and that it promises nothing.
group: internals
order: 40
---

**No promise: anything in `@bmesh/core/internal` may change or go in any release, also in a patch, and no changelog
says so.** An app and the author of an adapter need nothing of it. What they use is in `@bmesh/core`.

It holds two kinds of things:

- **Parts of the engine** that also work on their own: the [block cache](../block-cache/), the
  [virtualizer](../virtualizer/), the [group tree](../group-tree/), the machine behind the
  [lifecycle](../lifecycle/) and the [diagnostics](../diagnostics/), and the hosts that a shell attaches to a grid.
- **What the other packages of bmesh need of core**, such as the texts of the ready-made controls and the type
  `InternalGridApi`: a `GridApi` with the members whose names start with `_`. The object is the same one; `GridApi` only
  does not name them.

```ts
import { createVirtualizer } from "@bmesh/core/internal";

const rows = createVirtualizer({ rowHeight: 28, viewportHeight: 560 });
```

Both entries share their modules. `geometryOf(api)`, `interactionOf(api)` and `editSeamsOf(api)` give the same object
whichever package asks, and importing the internal entry adds nothing to a bundle but what you name.

If you use it, pin the exact version of `@bmesh/core`. When an app cannot do something without it, that is a gap in
`@bmesh/core`: open an issue.
