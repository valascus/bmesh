---
"@bmesh/core": minor
"@bmesh/react": minor
---

The look of a grid is one truth from the first frame on. The default is `{ banded: true, lines: "all" }`, which is what the themes draw, so "Banded rows" starts checked and its first click changes something. No grid looks different, but `setLook` or a `look` option with one of the two now keeps the other: `{ lines: "none" }` alone no longer takes the stripes away. Root always has `data-look-banded` and `data-look-lines`. `DensityHost.isLookExplicit` is removed.
