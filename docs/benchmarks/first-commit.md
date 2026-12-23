# What the first commit with rows spends (PF-MOUNT), 2026-12-23

Flat 100k, production React, 4x throttle, 1440 x 900, from the construction of the grid to the commit of the first rows. The limit
is 60 ms, the target 45. CPU profile at 100 µs, 40 mounts on warm pages for each column. The profiler costs time itself, and the
computer was in use: read the shares, not the sum.

| Part | before, ms | after, ms |
| --- | --- | --- |
| Text fit: read the styles of the new rows, decide each cell again | 16.5 | 0.2 |
| Text fit: make the probe cells and read the styles from them | 0.1 | 8.5 |
| Rows: clone, place and fill the cells | 9.3 | 11.7 |
| Rows: state, classes, aria | 3.9 | 3.0 |
| React: render | 9.1 | 9.4 |
| React: commit | 5.2 | 5.4 |
| First size of the viewport (a forced style and layout pass) | 3.3 | 3.2 |
| Core: create the grid, request, answer, row model, publish | 3.2 | 3.3 |
| Focus: the tab stop | 1.3 | 1.4 |
| Browser outside script, garbage collection | 4.8 | 3.7 |
| Test page: rows of the synthetic adapter, observer | 2.9 | 2.4 |
| Rest | 0.5 | 0.4 |
| **Sum (mean)** | **59.9** | **52.8** |

"After" is the first version of the change; the final one makes the probe cells with one copy less.

## The saving: the text metrics come before the rows

A cell whose text fits needs no clip (`rendering/cell-fit.ts`). To know that, the grid read the style of one cell per column after
the rows were in the document. The browser had to style all of them for it (780 elements, 9.9 ms), the answers were written into
the cells, and the browser styled the cells again for the paint (10.6 ms).

The columns are known before the rows. The hidden probe cells are now made right after the first commit, and the styles are read
from those (193 elements, 3.0 ms). The rows come in with the answer and are styled once (5.9 ms).

A rule of the app can match a real row and not its probe. The observer of the probes therefore reads one real cell per column after
the layout of the frame that brings the rows, and decides again before the paint (T-CF-10). T-CF-11 holds that nothing is read from
the first rows in their commit, and no cell is written twice; T-CF-12 that a column without a cell costs later commits nothing.

Pairs of pages in turns, forwards and backwards, 15 mounts on each, 10 rounds, without the two slow cores:

| | before | after | paired difference | lower in |
| --- | --- | --- | --- | --- |
| to the commit, ms | 57.3 | 52.2 | -4.9 | 8 of 10 |
| to the paint, ms | 100.3 | 97.8 | -4.0 | 7 of 10 |
| CPU time to the commit, ms | 50.8 | 46.5 | -3.8 | 8 of 10 |
| CPU time to the paint, ms | 89.4 | 88.5 | -1.8 | 6 of 10 |

A build against a copy of itself differed by 0 to 3 ms in such runs. Focus, row toggle, select all and vertical scrolling did not change.

## What is left

- The first size of the viewport has to be known before the first request (E-5). That is one forced layout.
- Cells, React's render and its commit are spread thin: no single function above 3 ms.
- The four probe cells per column. The two of selected rows could wait for the first selection, which would then pay for them.
