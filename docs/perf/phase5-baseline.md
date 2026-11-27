# Phase 5: 기준선 at size

B1 lets a 기준선 keep every document and drawing, gives it a 단계, and lets any list show what changed since a 기준선
or between two. This page records what that costs on the launch-size project while the day runs.

**Machine, server and world:** as R1 in [phase4.md](phase4.md#리허설-r1): the Linux bundle as shipped (Gradle's JDK 25
running `app/req.jar`), PostgreSQL 16 in podman with its defaults, the R1 world and plan, 500 people, and the browser
probes on one machine, with other agents' suites beside it. The database was restored from the same seed before each
run. The seed holds one 기준선 made before R1's additions (50,050 items, no documents), so the oldest point differs from
now by every row R1 added.

## The day, twice

`LoadTest day1`, 10 minutes, every browser probe (`web/e2e/rehearsal-perf.spec.ts`), including probe 8. LoadTest also
takes one 기준선 itself at about 4 minutes.

| | run 1 | run 2 |
|---|---|---|
| load average during (1 min) | 7.0 to 13.6 | 4.8 to 10.6 |
| host CPU p95 | 91% | 72% |
| bounds held | 36 of 37: 현황 p95 546 ms of 500 | 37 of 37: 현황 p95 410 ms |
| 프로그램 list GET p95 | 507 ms | 478 ms |
| 테이블 list GET p95 | 377 ms | 335 ms |
| document open p95 (writer / reader) | 36 / 22 ms | 19 / 17 ms |
| edit ack p95 | 28 ms | 21 ms |

Run 1's 현황 p95 is its third-slowest of 45 samples (945, 777, 546 ms), all within 12 s of the browser probes starting
(probes 1 to 3: the 20,000-row list, the hot document, 200 typists). No 기준선 was being made then: probe 8's ran about
two minutes later, and LoadTest's at 6 minutes. The host load peaked at 13.6, above any R1 run's 11.7. Run 2, at R1's
load, held it at 410 ms. Phase 4's R1 runs had 현황 at 325 to 376 ms, and the 489 to 559 ms of its first runs under the
same probes.

## Probe 8: a 기준선 made mid-day, three times

While each 기준선 is made, one person reads the 20,000-row 화면 list, the bell and a hot document's 문서 tab in a loop,
and the admin edits a 화면 of the probe's own. Then the 화면 list is compared with the newest 기준선, and the oldest
point is picked in the same compare.

| | run 1 | run 2 | bound |
|---|---|---|---|
| a 기준선 made (71,298 items, 146,928 links, 600 documents) | 1,933 to 2,476 ms | 1,988 to 2,453 ms | none: it does not block |
| 화면 list GET while made, p50 / p95 (n 19) | 221 / 419 ms | 240 / 507 ms | 1 s |
| 문서 tab click to drawn while made, p50 / p95 | 37 / 42 ms | 34 / 55 ms | 1 s |
| bell while made, p50 / p95 | 5.5 / 8.4 ms | 7.0 / 16.3 ms | 500 ms |
| edit while made, p50 / p95 | 10.4 / 27.3 ms | 12.1 / 30.2 ms | 300 ms |
| changes GET, 화면 against the newest (2 to 6 rows marked) | 242 to 563 ms | 243 to 372 ms | |
| 기준선 비교 click to counts drawn, 20,001 rows against the newest | 277 to 286 ms | 287 to 312 ms | 1 s |
| the oldest point picked to counts drawn (변경 300, 추가 16,001) | | 304 to 362 ms | 1 s |

Creation is one `REPEATABLE READ` transaction that copies rows with `insert … select`; edits, lists and the bell are
never blocked by it. The server logs each phase:

| phase | run 1 (4 baselines) | run 2 (4 baselines) |
|---|---|---|
| items (71,298 rows) | 526 to 758 ms | 561 to 652 ms |
| links (146,928 rows) | 1,126 to 1,561 ms | 1,184 to 1,545 ms |
| documents (600: pinned snapshot, updates since, readable copy) | 149 to 210 ms | 146 to 201 ms |
| labels (names and templates frozen) | 33 to 43 ms | 34 to 48 ms |

## What changed, per type

`GET /api/projects/{p}/baselines/changes?type=…&against=…`, three times each, on the server idle after run 1's day.
Each answer includes the child rows and links that changed.

| type | against the newest | against the oldest |
|---|---|---|
| 화면 (20,001) | 248 to 269 ms: 변경 40 (20 for their IO 항목) | 299 to 430 ms: 추가 16,001, 변경 300 |
| 테이블 | 238 to 255 ms: 변경 310 | 225 to 380 ms: 추가 350, 변경 429 (150 for links) |
| 프로그램 | 285 to 296 ms | 291 to 366 ms |
| BA 요구사항 | 81 to 87 ms: 변경 736 | 83 to 90 ms: 변경 1,000 |
| 컬럼 | 74 to 78 ms | 88 to 93 ms: 추가 3,500 |

A live list being compared asks again at most every 5 s, and only while its rows change: one such GET, about 250 to
300 ms of one connection for the 화면 list, per compared list per 5 s.

## Storage

After run 2 (5 baselines: the seed's, probe 8's three, LoadTest's), with their indexes:

| table | size | rows | per full 기준선 |
|---|---|---|---|
| `baseline_item` | 117 MB | 335,292 | about 25 MB (71,298 items) |
| `baseline_link` | 104 MB | 733,937 | about 21 MB (146,928 links) |
| `baseline_doc` | 13 MB | 2,400 | about 3.3 MB (600 readable copies and drawings) |
| `baseline_doc_update` | 14 MB | 110,418 | about 3.5 MB (23,000 to 39,000 updates, 0.5 to 0.8 MB of data) |

A 기준선 of the launch-size project takes about 53 MB. The Yjs snapshots it pins stay in `doc_snapshot` (2.2 MB in all)
instead of being thinned.

## How to run it

As R1's steps 1 to 6 in [phase4.md](phase4.md#how-to-run-it); probe 8 runs with the others. Its numbers are in
`runs/day/probe.log` (`probe 8: …` lines), and the server log has `baseline {id} of project {p}: items … links …
documents … labels …` per 기준선.
