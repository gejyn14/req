# Phase 4 performance

Phase 4 draws the 엔터티 and 테이블 lists as 논리 ERD and 물리 ERD (P4a). This page records how a large 물리 ERD
behaves in the browser.

**Machine:** Apple M1 Max (10 cores), 32 GB, macOS 26.6.2, Gradle's JDK 25 toolchain, PostgreSQL 16 (Testcontainers
`postgres:16`), Chromium from Playwright 1.65.1, headless, 1440 × 900. The server, PostgreSQL and the browser ran on this
one machine. Other agents' builds and test suites ran beside every run; the load average (1, 5 and 15 minutes) is in each
table.

## The diagram

`web/e2e/erd-perf.spec.ts` (tagged `@perf`, so only `PERF=1 E2E_PORT=… npx playwright test e2e/erd-perf.spec.ts` runs
it) makes its own 업무 on the e2e server and fills it through the list's batch path:

| | count |
|---|---|
| 테이블 | 500 |
| 컬럼, 10 per 테이블 (the first marked PK) | 5,000 |
| ERD_REL 1:N, from each 테이블 to the next in its group of ten | 450 |

The 업무 view of the 물리 ERD holds all 500 boxes. The first visit lays out the boxes nobody has placed (dagre, per
connected group, groups in rows) and stores their places; every later visit draws from the stored places.

## Bounds and runs

- **First render** under 2 s: navigation start to the frame in which every box in the DOM is measured and shown (React
  Flow keeps a box hidden until it has its size). `erd:first-render` is the page's own mark, set after the first fit.
- **Pan and zoom** p95 frame under 33 ms: `requestAnimationFrame` intervals while the wheel zooms in 12 steps, the pane is
  dragged 80 steps out and back, and the wheel zooms out 16 steps (about 4.8 s, 285 frames).
- **List edit** within 300 ms: a 테이블 on screen renamed through `POST /api/projects/{p}/batch` from the test process;
  `Date.now()` before the request leaves to the `MutationObserver` that sees the new name on the open diagram. That is
  the whole trip: HTTP, the commit, the `items` message over /ws, the store and the redraw.

At the fitted zoom all 500 boxes and 450 lines are in view, so all of them are in the DOM: the worst case for drawing.
Past 150 boxes the canvas draws only the boxes in view (`onlyRenderVisibleElements`), which matters once zoomed in.

| run | measure | result | load average |
|---|---|---|---|
| 1 | first visit, unplaced: layout, store, first boxes (`erd:first-render`) | 1,028 ms | 3.16 3.93 4.25 |
| | first render, stored places: `erd:first-render` / every box shown | 635 / **830** ms | 3.16 3.93 4.25 |
| | | 538 / **734** ms | 3.39 3.96 4.26 |
| | | 572 / **821** ms | 3.39 3.96 4.26 |
| | pan and zoom, 285 frames | p50 16.7, **p95 16.8**, max 50.1 ms | 3.39 3.96 4.26 |
| | list edit to diagram, 5 renames | 67, 71, 56, 89, 66 ms (**max 89**) | 3.62 to 3.67 |
| 2 | first visit, unplaced | 788 ms | 3.45 3.93 4.24 |
| | GET /api/diagrams/{id}, 5 after 3 warm-ups | p50 52, max 59 ms; 1,805,040 bytes of JSON | 3.73 3.98 4.26 |
| | first render, stored places: `erd:first-render` / every box shown | 574 / **768** ms | 3.73 3.98 4.26 |
| | | 498 / **696** ms | 3.73 3.98 4.26 |
| | | 575 / **776** ms | 3.73 3.98 4.26 |
| | pan and zoom, 286 frames | p50 16.7, **p95 16.8**, max 50.0 ms | 3.73 3.98 4.26 |
| | list edit to diagram, 5 renames | 70, 70, 66, 62, 69 ms (**max 70**) | 3.68 to 3.91 |

All three bounds hold with room: first render about 0.8 s of 2 s, p95 frame one 60 Hz frame of 33 ms, a list edit under
0.1 s of 0.3 s.

## What the numbers do not cover

- Headless Chromium on an M1 Max. The office PCs run Edge on Windows with integrated graphics; a frame there will cost
  more. The p95 has twice its own size in room.
- One viewer. Each further viewer of the same diagram gets the same `items`, `diagram` and `drag` messages; a drag sends
  at most 20 messages a second per mover to each viewer of the diagram.
- The diagram payload is 1.8 MB of JSON for 5,500 items. It is read once per visit and after a reconnect, not on edits.
