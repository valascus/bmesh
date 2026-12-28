# 2026-12-28: before and after the visible faults and the two-level headers

Apple M1 Ultra, macOS, production build, 4x CPU throttle, builds in turns, 5 rounds. **Not a quiet run:** other work used 20 to 100% of the processor,
and 52 of 53 steps began above 15%. So this compares the two builds, which met the same noise; it is no record of the limits, though all of them were met.

- **before** `cecfe603`
- **now** `4224f790`

Medians, lowest to highest round in brackets.

| Measure (limit)                                    | before           | now              |
| -------------------------------------------------- | ---------------- | ---------------- |
| Horizontal scroll, p95 ms (10)                     | 3.41 (2.67-3.78) | 3.05 (2.52-3.67) |
| Focus move, script ms (3)                          | 2.32 (1.79-2.70) | 2.09 (1.54-2.26) |
| Select all, script ms (4)                          | 2.08 (1.73-2.34) | 1.89 (1.56-2.23) |
| Live patches, 1,000 a second, p95 ms per frame (4) | 1.61 (1.41-1.84) | 1.38 (1.34-1.82) |
| Live patches in a grouped view, p95 ms             | 1.50 (1.19-1.74) | 1.65 (1.21-1.67) |
| Mount to the paint, ms (100)                       | 54.3 (53.4-59.6) | 54.6 (52.2-63.4) |
| A key in an editor, ms (2)                         | 1.47 (1.11-1.87) | 1.47 (1.30-1.63) |
| Paste of 500 rows by 10 columns, script ms (50)    | 21.7 (19.5-24.8) | 22.5 (19.0-26.3) |
| Open a group with rows, ms (60)                    | 32.8 (29.8-37.0) | 32.7 (29.4-34.9) |
| The same over the reference (1.15)                 | 1.13 (1.05-1.23) | 1.13 (1.06-1.13) |

Core alone, without a throttle, 60,000 local rows in 600 open groups, four turns each (median of the turns):

| Measure                               | Firefox before | Firefox now | Chromium before | Chromium now |
| ------------------------------------- | -------------- | ----------- | --------------- | ------------ |
| A frame of a scroll, mean ms          | 0.53           | 0.59        | 0.31            | 0.37         |
| A row above goes to another group, ms | 26.9           | 25.7        | 17.8            | 18.0         |

Heap of a grid at the cap of its cache (40 MB): 4.2 to 4.9 MB before, 4.6 to 5.0 MB now, three turns each.
