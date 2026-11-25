# Phase 2 performance

P6 asks for the 요구사항추적표 of a whole project in under 2 s. Phase 2 also flags items for 영향확인 by walking links
(P4), and how far that walk reaches at 50,000 items was unknown. This page records the runs that measure both.

**Machine:** Apple M1 Max (10 cores), 32 GB, macOS 26.6.2, JDK 25.0.5, PostgreSQL 16 (Testcontainers `postgres:16`).
The server, PostgreSQL and the client ran on this one machine. **Every run was measured under concurrent load**: other
agents' Gradle builds and test suites ran beside it (1-minute load average 3.3 to 4.0 on 10 cores).

## The seed

`TraceMatrixTimingTest` builds one project of 50,050 items and 146,227 links in 6.3 s (unnest inserts), then vacuums
and analyzes `item` and `link`.

| | count |
|---|---|
| 업무, 현행 시스템 | 10, 3 |
| 원장 목표, 현업 요구사항, BA 요구사항 | 50, 1,000, 1,000 |
| 엔터티, 화면, 프로그램, 인터페이스, 테이블, 단위테스트 | 1,000, 4,000, 8,000, 500, 1,500, 4,000 |
| children (화면 IO 3 per 화면, 프로그램 IO 1, 컬럼 5 per 테이블, 엔터티 속성 1 or 2) | 29,000 |
| 신규 | 20% of 산출물; a child is 신규 with its parent, else 10% |
| a required field empty | 30% of the items whose type has one; one 업무 hides 화면 `content`, one adds a required 프로그램 field |

Links, each pair once:

- GOAL_REQ 900 (a 원장 목표 has 18 현업 요구사항). REFINES 950: 현업 k to BA k for k < 900, and 50 현업 to a second BA.
  100 현업 and 50 BA 요구사항 are left without one.
- REQ_ITEM about 9 per BA 요구사항 (2 화면, 4 프로그램, a 테이블, a 컬럼, sometimes an 인터페이스, 엔터티 or
  단위테스트); 31 BA 요구사항 name none.
- USES: every 화면 uses 3 프로그램. Every 프로그램 calls 2 of 200 common 프로그램, and 20% call one more. Every
  프로그램 uses 10 테이블. Five hub 테이블 (공통코드 and the like) draw 6,000, 4,000, 3,000, 2,500 and 2,000 random
  users from the 8,000 프로그램 (4,233 to 1,768 distinct). 25% of 프로그램 use an 인터페이스.
- TESTS: each 단위테스트 tests a 프로그램 (70%) or a 화면, half of them a second 프로그램. MAPS 1,000. ERD_REL 4,000.

The shape of the USES graph (the common 프로그램 especially) is a guess at a real system, not taken from one.

## 요구사항추적표

The answer: 1,100 rows, 29,957 items named, 5,679,361 bytes of JSON and 661,909 gzipped. Gaps: BIZ_WITHOUT_BA 100,
BA_WITHOUT_DELIVERABLE 31, NEW_WITHOUT_REQ 7,038, UNTESTED 6,548, UNDOCUMENTED 14,523, IMPACT 0 (nothing flags until U4).

Each GET with `Accept-Encoding: gzip`. The phases are the server's own DEBUG lines; the GET is the client's wall time.
Cold is the first build after the seed; warm is the next 20.

| run | | items read | links read | undocumented read | build | JSON and gzip | **HTTP GET** |
|---|---|---|---|---|---|---|---|
| 1 | cold | 81.8 | 6.9 | 56.0 | 81.5 | 69.1 | **318.4** |
| | warm p50 / p95 / max | 55.4 / 63.2 / 64.5 | 5.5 / 5.9 / 6.1 | 52.5 / 55.9 / 61.5 | 24.0 / 35.9 / 43.7 | 23.4 / 28.2 / 33.1 | **171.4 / 195.3 / 199.2** |
| 2 | cold | 67.4 | 10.5 | 53.1 | 80.3 | 58.6 | **287.3** |
| | warm p50 / p95 / max | 56.6 / 75.9 / 85.9 | 5.7 / 9.7 / 10.9 | 53.1 / 54.5 / 88.0 | 23.4 / 30.5 / 39.9 | 24.5 / 31.2 / 38.9 | **171.2 / 209.9 / 256.8** |
| 3 | cold | 82.6 | 12.0 | 60.6 | 70.2 | 65.8 | **312.1** |
| | warm p50 / p95 / max | 55.2 / 59.8 / 67.0 | 5.6 / 6.6 / 6.8 | 52.9 / 56.9 / 59.9 | 25.0 / 34.9 / 42.7 | 25.6 / 30.4 / 32.3 | **175.3 / 191.0 / 196.1** |
| 4 | cold | 63.7 | 6.7 | 56.5 | 72.8 | 59.1 | **276.1** |
| | warm p50 / p95 / max | 58.3 / 67.9 / 72.2 | 5.5 / 6.4 / 11.2 | 53.3 / 60.3 / 81.3 | 23.1 / 35.9 / 37.1 | 23.1 / 27.1 / 66.4 | **173.9 / 210.0 / 219.6** |

All in ms. Bound: GET p95 under 1,200 ms (the server's share of P6's 2 s); the test fails above it. **Met**: p95 191 to
210 ms in four runs, cold 276 to 318 ms.

- The three reads run in one read-only REPEATABLE READ transaction, so the build sees one snapshot.
- The links read is an `Index Only Scan using link_project` (V14: `link (project_id, link_type) include (from_id,
  to_id)`), 5 to 6 ms for about 16,500 links of the four traced types. The test checks the plan.
- The limiter is the two reads of `item`: every live item of the project (55 ms) and the items with an empty required
  field (53 ms, a `jsonb_exists_all` check per item). Together they are 108 of the 172 ms median.
- The GET's median is about 10 ms above the sum of the phase medians. Inferred, not timed: the template lookups, the
  HTTP layer and reading 662 KB on loopback.

### In the browser

`perf.spec.ts` (@perf) serves the answer above from the file the timing test writes and times navigation start to the
first rows on screen (`matrix:first-rows`, after the next paint). Chromium, three runs:

| run | first rows |
|---|---|
| 1 | 281 ms |
| 2 | 288 ms |
| 3 | 283 ms |

Bound: under 2,000 ms. **Met.**

The page asks for the matrix once its project is known, so the server's time adds to this. With the GET's warm p95
(210 ms) the page shows its first rows in about 0.5 s (inferred: a sum of the two measurements, not one run). On a
network, 662 KB takes about 5 ms at 1 Gbps and 55 ms at 100 Mbps (inferred). That leaves P6's 2 s about four times
the time measured. The browser timing was not run against a server holding the 50,050 items: the e2e server has no
seed of that shape.

### How to run it

Every server command needs the podman variables of [DEVELOPMENT.md](../DEVELOPMENT.md).

```bash
# About 35 s. Prints MATRIX_TIMING lines and writes server/build/trace-matrix-50k.json.
IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.matrix.TraceMatrixTimingTest -i | grep MATRIX_TIMING

# The browser's part, on that file (MATRIX_JSON names another). Needs the e2e server (playwright.config.ts starts it).
cd web && npm run build && PERF=1 npx playwright test e2e/perf.spec.ts -g 50,050
```

## 영향확인 closure

On the same seed, a recursive statement (test-only, in `TraceMatrixTimingTest`) walks what an edit of one source would
flag under P4 and O3:

- GOAL_REQ, REFINES, REQ_ITEM, MAPS and TESTS propagate from → to; USES propagates to → from; ERD_REL does not.
- A child reached is flagged and the walk goes on from its parent, which is not flagged for it. A child source walks
  from its parent. Only live items count, and the source is never flagged.

It ran for 71 sources: the 60 with the most propagating links of their own, the first 10 원장 목표, and a hub 테이블's
컬럼. The 20 whose closure is largest, each run three times (run 3; runs 2 and 4 give the same sizes, and medians at
most 54 ms apart from these):

| source | its own propagating links | items flagged | median (min to max) |
|---|---|---|---|
| GOAL-00007 | 18 | 15,742 | 164.9 ms (157.6 to 176.5) |
| TBL-00000 (hub) | 4,233 | 15,112 | 166.0 ms (162.1 to 191.4) |
| TBL-00000 › C0 (its 컬럼) | 0 | 15,112 | 163.0 ms (159.7 to 165.6) |
| TBL-00001 (hub) | 3,149 | 13,863 | 151.6 ms (136.7 to 152.9) |
| TBL-00002 (hub) | 2,491 | 13,162 | 135.6 ms (132.9 to 139.2) |
| GOAL-00005 | 18 | 12,896 | 143.9 ms (133.4 to 146.1) |
| GOAL-00009 | 18 | 12,674 | 129.6 ms (128.4 to 130.0) |
| GOAL-00006 | 18 | 12,328 | 127.6 ms (126.7 to 132.7) |
| GOAL-00004 | 18 | 12,316 | 129.0 ms (124.8 to 129.9) |
| GOAL-00003 | 18 | 12,180 | 124.9 ms (117.1 to 125.6) |
| TBL-00003 (hub) | 2,146 | 12,090 | 135.9 ms (122.9 to 144.4) |
| GOAL-00000 | 18 | 11,958 | 122.0 ms (120.9 to 128.8) |
| GOAL-00002 | 18 | 11,866 | 130.4 ms (127.8 to 136.9) |
| GOAL-00001 | 18 | 11,583 | 122.1 ms (122.0 to 143.5) |
| TBL-00004 (hub) | 1,768 | 11,573 | 122.3 ms (114.7 to 126.5) |
| GOAL-00008 | 18 | 11,449 | 118.8 ms (118.2 to 119.5) |
| PGM-00039 (common) | 107 | 456 | 5.2 ms (4.6 to 5.3) |
| PGM-00018 (common) | 104 | 451 | 4.6 ms (4.5 to 4.9) |
| PGM-00124 (common) | 87 | 428 | 4.4 ms (4.2 to 4.5) |
| PGM-00188 (common) | 100 | 426 | 4.2 ms (4.1 to 4.3) |

All 71 took 2.4 to 2.6 s in each run. A sample of ordinary sources, every 20th BA 요구사항 (50): p50 1,521 items
flagged, p90 2,135, max 3,421, none over 10,000; 0.7 s for all 50.

**The plan uses the link indexes.** `explain (analyze, buffers)` of the widest (GOAL-00007, 182 to 213 ms in four
runs): each step of the recursion probes `link_link_type_from_id_to_id_key` (an index-only scan on `link_type = any(...)
and from_id`) for the forward links and `link_to` for USES backwards, then `item_pkey` for the item; no sequential scan.
Each probe costs 1 to 6 µs over 15,762 loops. `link_from` is not used: the unique key on (link_type, from_id, to_id)
serves the forward step.

**The time is fine; the size is the risk.** A typical BA 요구사항 flags 1,500 items, and a 원장 목표 or a hub 테이블
flags 11,000 to 16,000, up to 31% of the project. Why, inferred from the seed's shape and not traced step by step: USES
propagates backwards with no end. A 테이블 reached flags every 프로그램 that uses it (about 53 for an ordinary 테이블
here, 1,768 to 4,233 for a hub), then each of their callers and 화면, and the 단위테스트 of all of them. A common
프로그램 alone flags about 450. A BA 요구사항 here names a 테이블 and a 컬럼, so it reaches about 100 프로그램 through
them, two or three of them common ones. A 원장 목표 adds up its 19 BA 요구사항. How U4 bounds that (a depth, stopping
at 테이블 or common 프로그램, or showing the count before flagging) is a design question for P4, not a performance one.

## 영향확인 reach and the hop bound (U4 Step 0)

`ImpactReachTimingTest` (same seed, now `req.support.ProjectSeed`, with owners added after the links so the random
sequence and the counts above are unchanged: 25 people per 업무, 250 in all; a top-level item belongs to one of its
업무's people by a hash of its id, a child to its parent's). It walks what one change flags at one hop, two hops and
unbounded, with P4a's source rule: only 원장 목표, 현업 and BA 요구사항, and 산출물 that are 신규 (origin NEW) or 변경
(현행 and named by a live BA 요구사항) raise flags. Directions as above. A step between a child and its parent is not a
hop: a child reached is flagged and the walk goes on from its parent at the same depth. Run under the same kind of load
(1-minute load average 2.9 to 4.1).

P4a leaves 10,912 top-level sources of 21,050: all 2,050 요구사항, 887 of 1,500 테이블, 4,130 of 8,000 프로그램,
2,063 of 4,000 화면. Three of the five hub 테이블 (TBL-00000, -00001, -00004) are 현행 and named by no BA 요구사항, so
an edit of them flags nothing; TBL-00002 and TBL-00003 are 신규 or 변경 and do.

Walking every one of the 10,912 two hops deep took 5.8 s in all: p50 0.3 ms, p95 1.8 ms, max 62.5 ms a source.

**Items flagged per change**, p50 / p90 / max, and the most any one owner gets, p50 / max:

| sources | 1 hop | 2 hops | unbounded | one owner, 1 hop | one owner, 2 hops | one owner, unbounded |
|---|---|---|---|---|---|---|
| every 20th BA 요구사항 (50) | 9 / 10 / 11 | 127 / 141 / 205 | 1,486 / 2,131 / 3,421 | 1 / 2 | 4 / 5 | 13 / 24 |
| 25 신규/변경 테이블, evenly spaced | 52 / 62 / 2,491 | 299 / 496 / 9,634 | 854 / 1,564 / 13,162 | 2 / 21 | 5 / 55 | 8 / 74 |
| 25 신규/변경 프로그램, evenly spaced | 3 / 5 / 88 | 3 / 7 / 269 | 3 / 7 / 348 | 1 / 3 | 1 / 4 | 1 / 5 |
| those 50 테이블 and 프로그램 together | 41 / 60 / 2,491 | 144 / 395 / 9,634 | 171 / 1,044 / 13,162 | 2 / 21 | 3 / 55 | 4 / 74 |
| all 10,912 eligible sources | p50 1, p90 10, p99 69, max 2,491 | p50 3, p90 147, p99 403, max 9,634 | (not walked) | 1 / 21 | 1 / 55 | |

Over 2,000 items: 2 sources at one hop (the two eligible hubs), 11 at two hops. Over 200: 2 at one hop, 848 at two
hops (682 of them 테이블, 63 BA 요구사항, 101 프로그램).

**The 20 widest sources at two hops** (one owner at most of the owners touched, at 1 hop / 2 hops / unbounded):

| source | 1 hop | 2 hops | unbounded | one owner at most | owners touched | 2-hop statement |
|---|---|---|---|---|---|---|
| TBL-00002 (hub) | 2,491 | 9,634 | 13,162 | 21 / 55 / 74 | 250 / 250 / 250 | 62.5 ms |
| TBL-00003 (hub) | 2,146 | 8,374 | 12,090 | 19 / 49 / 65 | 250 / 250 / 250 | 49.0 ms |
| REQ-B-00607 | 9 | 4,282 | 15,138 | 1 / 29 / 79 | 9 / 250 / 250 | 14.4 ms |
| REQ-B-00894 | 9 | 3,200 | 13,886 | 1 / 24 / 75 | 9 / 250 / 250 | 10.9 ms |
| REQ-B-00569 | 9 | 3,199 | 13,958 | 1 / 24 / 75 | 9 / 250 / 250 | 10.3 ms |
| REQ-B-00624 | 9 | 3,196 | 13,885 | 1 / 24 / 76 | 9 / 250 / 250 | 10.7 ms |
| ENT-00001 | 1 | 3,150 | 13,864 | 1 / 24 / 75 | 1 / 250 / 250 | 10.3 ms |
| REQ-B-00925 | 9 | 2,560 | 13,194 | 1 / 21 / 74 | 9 / 250 / 250 | 9.2 ms |
| REQ-B-00446 | 9 | 2,554 | 13,192 | 1 / 21 / 74 | 9 / 250 / 250 | 8.4 ms |
| ENT-00002 | 1 | 2,492 | 13,163 | 1 / 21 / 74 | 1 / 250 / 250 | 8.8 ms |
| REQ-B-00830 | 8 | 2,199 | 12,190 | 1 / 19 / 65 | 8 / 250 / 250 | 7.2 ms |
| REQ-B-00135 | 8 | 1,835 | 11,789 | 1 / 16 / 65 | 8 / 250 / 250 | 6.6 ms |
| REQ-B-00796 | 8 | 1,822 | 11,705 | 1 / 15 / 66 | 8 / 250 / 250 | 6.4 ms |
| TBL-01328 | 70 | 700 | 2,196 | 3 / 8 / 17 | 59 / 239 / 250 | 3.2 ms |
| TBL-01216 | 56 | 649 | 2,145 | 2 / 9 / 18 | 49 / 226 / 249 | 3.1 ms |
| TBL-00448 | 67 | 604 | 1,954 | 2 / 9 / 16 | 62 / 229 / 250 | 2.9 ms |
| TBL-00638 | 70 | 579 | 1,605 | 2 / 10 / 15 | 64 / 226 / 250 | 2.8 ms |
| TBL-00340 | 60 | 574 | 1,882 | 2 / 7 / 16 | 53 / 224 / 250 | 3.0 ms |
| TBL-01078 | 62 | 569 | 1,710 | 3 / 7 / 14 | 57 / 225 / 250 | 2.7 ms |
| TBL-00660 | 58 | 559 | 1,694 | 2 / 7 / 14 | 54 / 226 / 250 | 3.3 ms |

The BA 요구사항 and 엔터티 in that list reach two hops wide because they name (REQ_ITEM) or map (MAPS) a hub 테이블 or
one of its 컬럼: the second hop is every 프로그램 that uses the hub.

**Decision: one hop.** The rule was two hops unless, at two hops, the median BA 요구사항 flags more than 200 items or any
single source more than 2,000. The median BA 요구사항 flags 127 at two hops, under its limit, but the widest source,
the hub TBL-00002, flags 9,634, and 11 sources pass 2,000. So U4 walks one hop.

Even at one hop the two eligible hubs flag 2,491 and 2,146 items, over the 2,000 line; no other source flags more than
200 (the widest 프로그램 104). That is the hub's own users (USES backwards, one step), which no hop bound below one can cut. Spread over owners
it is at most 21 items for any one person; the same hub at two hops gives one person up to 55.

### How to run it

```
IMPORT_TIMING_50K=1 ./gradlew :server:test --tests 'req.impact.ImpactReachTimingTest'
# About 25 s. Prints IMPACT_REACH lines (in the test's XML report under server/build/test-results/test/).
```

## 영향확인 live: a rename to the 프로그램 list's mark (U4)

`ImpactTimingTest`, on the same seed, with the lanes running as the e2e server runs them (`req.changes.background=true`)
and the one-hop bound. A socket subscribed to the 프로그램 list renames a 신규 테이블 over the socket (a grid edit), then
waits for the list's `impact` message. Timed from the rename's ack to that message: the IMPACT lane wakes on the
commit, walks the source one hop, upserts the flags, and after its commit the counts reach the list's subscribers.
40 tables, renamed one after another, evenly spaced over the 신규 테이블 a program uses: the first is the hub TBL-00002,
which 2,491 programs use; the other 39 are used by 39 to 65 programs (median 55). 1-minute load average 5.5 to 6.4 while
it ran.

| renames | p50 | p95 | max |
|---|---|---|---|
| 40 | 10 ms | 12 ms | 104 ms (TBL-00002: 2,491 flags, all 2,491 programs in one message) |

The 2 s bound holds with room: the hub's 2,491-row upsert is the slowest, at about a tenth of a second. The e2e
`impact.spec.ts` checks the same 2 s in the browser on the small e2e seed, from ba1's Enter in the 테이블 grid to the
mark on dev1's 프로그램 row.

### How to run it

```
IMPORT_TIMING_50K=1 ./gradlew :server:test --tests 'req.impact.ImpactTimingTest'
# About 30 s. Prints IMPACT_LIVE lines (in the test's XML report under server/build/test-results/test/).

## 기준선

A 기준선 copies every live item and every link between live items in one REPEATABLE READ transaction
(`BaselineService.create`): two `insert … select` statements, then the names and templates it is read with. The
guess was under 5 s at 50,000 items; a 기준선 list should open in under 1 s.

### Taking one at 50,050 items

On the seed above, `TraceMatrixTimingTest` takes three 기준선 of the whole project after its other steps, with the
server's phases from its debug log:

| run | total | items copied | links copied | names and templates |
|---|---|---|---|---|
| 1 | 1,224 ms | 332 ms (50,050) | 854 ms (146,227) | 28 ms |
| 2 | 1,214 ms | 337 ms | 844 ms | 30 ms |
| 3 | 1,215 ms | 323 ms | 870 ms | 19 ms |

An earlier run of the same test gave 1,180, 1,249 and 1,254 ms. Bound: under 5,000 ms. **Met.** The links are two
thirds of the time: each copied link is checked against the copied items at both ends (inferred from the statement; the
plan was not read). [The 리허설](#리허설-the-first-morning-at-full-size) read it later. A second 기준선 taken after
autovacuum had analyzed the first planned that check as a loop over both copies and ran for minutes. The copy now
analyzes what it wrote.

No item is locked while it runs, so edits go on meanwhile; an edit that commits during it is wholly in or wholly out of
the copy (`BaselineApiTest`).

The same test then reads the largest lists of the copy over HTTP with gzip, warm, 10 times each, beside the live list:

| list | rows, links | 기준선 p50 / p95 | live p50 / p95 |
|---|---|---|---|
| 화면 IO 항목 | 12,000, 0 | 117 / 128 ms | 91 / 94 ms |
| 프로그램 | 8,000, 133,277 | 915 / 1,266 ms | 689 / 862 ms |

The copy's 프로그램 list is about 0.2 s slower than the live one. Inferred, not traced: its links are read with both
ends joined to `baseline_item`, where the live read joins `item`. Not tuned in this unit; the bound below is the one
the brief sets.

Since [목록 응답 크기](#목록-응답-크기), the copy's 프로그램 list takes 443–451 / 471–511 ms and the live one 214–242 /
230–427 ms, in the same test.

### A 20,000-row 기준선 list in the browser

On a server seeded with the load test's 20,000 screens of 증거금 (`--seed 20000`, as in [phase1.md](phase1.md)),
`perf.spec.ts` (@perf) takes a 기준선 over HTTP, opens its 화면 list and times navigation start to the first rows on
screen (`list:first-render`), then deletes it. Chromium, three runs, beside the live list's test in the same runs:

| run | 기준선 taken (HTTP) | 기준선 list first rows | live list first rows |
|---|---|---|---|
| 1 | 154 ms | 515 ms | 542 ms |
| 2 | 151 ms | 522 ms | 522 ms |
| 3 | 153 ms | 490 ms | 490 ms |

Bound: under 1,000 ms. **Met.**

### How to run it

```bash
# Prints BASELINE_TIMING lines after the MATRIX_TIMING ones.
IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.matrix.TraceMatrixTimingTest -i | grep BASELINE_TIMING

# A server on its own port, seeded with 20,000 screens, then the browser's part.
./gradlew :server:bootTestRun --args='--spring.profiles.active=e2e --server.port=18180'
./gradlew :loadtest:run --args="--base http://127.0.0.1:18180 --admin admin:<admin password> --setup --users 500 --seed 20000 --duration 0s"
cd web && npm run build && PERF=1 E2E_PORT=18180 npx playwright test e2e/perf.spec.ts -g "20,000-row"
```

## The bell: notifications to sockets (U5)

Three timings with the lanes running as the e2e server runs them (`req.changes.background=true`), each run twice.
1-minute load average 5.1 to 6.3: other agents' builds and suites ran beside them.

### A status change to 100 people

`NotifyTimingTest`: a 현업 요구사항 refined by 50 BA 요구사항, each with its own owner and author, so P5 tells 100
people, each with a socket open. Its author submits it (작성중 → 제출). Timed from the submit's commit to the last of
the 100 sockets' `inbox` message: the NOTIFY lane wakes on the commit, finds the 100, upserts their rows in one
statement, and after its commit reads their 100 unread counts in one query and sends each its own. 20 such 현업
요구사항, submitted one after another:

| run | submits | p50 | p95 | max |
|---|---|---|---|---|
| 1 | 20 | 5 ms | 5 ms | 9 ms |
| 2 | 20 | 6 ms | 7 ms | 7 ms |

Bound: p95 under 500 ms. **Met.** The 100 test users' passwords are hashed at bcrypt cost 4 (the server uses 12) so
their sign-ins take a moment; sign-in is not timed.

### The hub's rename: one IMPACT note per owner

`ImpactNotesTimingTest`, on the 50,050-item seed: TBL-00002 renamed over the socket five times. Each rename flags the
2,491 programs that use it (one hop); they belong to all 250 owners, so the IMPACT lane writes 250 notes in the commit
that writes the flags, one per owner, and pushes each owner's unread count after it. The busiest owner (not the
table's own, whom NOTIFY tells of the rename too) has 19 of those programs in run 1 and 21 in run 2: owners go by a
hash of the item id, which differs between runs. Timed from the rename's ack to the 프로그램 list's `impact` message
and to that owner's `inbox` message, both sent after the same commit:

| run | 1st rename (250 notes inserted): mark / push | renames 2 to 5 (the 250 updated): push |
|---|---|---|
| 1 | 97 / 97 ms | 61 to 102 ms |
| 2 | 146 / 146 ms | 64 to 92 ms |

The owner's unread count stayed 1 through all five: one note, its count replaced (19 or 21), not one per program.
U4 measured 104 ms from this rename to the mark before notes existed, and `ImpactTimingTest`, which now writes the
notes too, measured 108 ms for it in run 2. The notes' own share was not isolated; it is within the spread between
runs. Bound: the 2 s of the mark (P4), **met**.

### The 프로그램 list's load with its impactCounts (U4's open item)

The same test then loads the 프로그램 list 20 times while those 2,491 flags are open: `GET
/api/projects/{p}/items?type=PROGRAM`, 8,000 rows, 48.9 MB of JSON (no gzip asked), and, beside each GET, the
impactCounts query alone (`ImpactService.counts`).

| run | GET p50 | GET p95 | GET max | impactCounts p50 | impactCounts p95 |
|---|---|---|---|---|---|
| 1 | 1,140 ms | 1,242 ms | 1,251 ms | 15.4 ms | 24.9 ms |
| 2 | 1,112 ms | 1,303 ms | 1,470 ms | 10.2 ms | 25.6 ms |

The counts are 1 to 2% of the load; the load is the 8,000 rows' JSON. No bound was set for this list; the record is
for comparison with later work on list size. That work is [목록 응답 크기](#목록-응답-크기): the answer is now 14.5 MB
of JSON.

### How to run it

```
IMPORT_TIMING_50K=1 ./gradlew :server:test --tests 'req.inbox.NotifyTimingTest' --tests 'req.impact.ImpactNotesTimingTest'
# About 1.5 min with the seed. Prints NOTIFY_TIMING, IMPACT_NOTES and LIST_IMPACT lines
# (in the tests' XML reports under server/build/test-results/test/).
```

The timing tests of one configuration share a cached Spring context: each starts the lanes before it and stops them
after, so they can run in one JVM.

## 개발 명세

`GET /api/items/{id}/spec` reads one item, its children, what they link to one hop away, the requirements above, and
their templates, 영향확인 reasons and open comment counts, in one read-only REPEATABLE READ transaction
(`DevSpecService`). The guess was under 500 ms on the server and under 1 s in the browser.

`DevSpecTimingTest` seeds the project above with `ProjectSeed`, gives one 테이블 300 컬럼 (295 added to its 5; 50,345
items in all), vacuums and analyzes, then reads three 명세:

| case | item | linked items | children | JSON (gzip) |
|---|---|---|---|---|
| the widest BA 요구사항 (most links) | REQ-B-00040 | 13 (원장 목표, 현업, 2 화면, 4 프로그램, 테이블, 컬럼, 인터페이스, 엔터티, 단위테스트) | 17 | 25 KB (2.9 KB) |
| a 테이블 of 300 컬럼 (the non-hub 테이블 most named by BA 요구사항) | TBL-00274 | 80 (12 requirements, 6 테이블, 엔터티, 61 프로그램 using it) | 331 | 181 KB (10.9 KB) |
| the hub 테이블 with the most users | TBL-00000 | 4,240 (4,233 프로그램 using it) | 21 | 2,466 KB (112 KB) |

Each GET with `Accept-Encoding: gzip`, as admin; cold is the first after the seed, warm the next 20. "Service" is
`DevSpecService.spec` called directly, warm, 20 times: the reads and their assembly without JSON or HTTP. Three runs,
under the same kind of load as above (1-minute load average 5.0 to 5.8):

| case | run | cold GET | warm GET p50 / p95 / max | service p50 / p95 |
|---|---|---|---|---|
| BA 요구사항 | 1 | 74.7 | 29.3 / 42.1 / 46.6 | 19.3 / 25.1 |
| | 2 | 101.5 | 33.6 / 40.8 / 67.1 | 20.1 / 24.6 |
| | 3 | 68.8 | 33.5 / 45.3 / 45.9 | 19.6 / 22.7 |
| 테이블, 300 컬럼 | 1 | 48.1 | 45.9 / 74.2 / 94.3 | 29.9 / 37.8 |
| | 2 | 54.5 | 43.0 / 55.9 / 64.6 | 28.4 / 35.9 |
| | 3 | 56.0 | 38.7 / 48.6 / 49.8 | 33.2 / 48.5 |
| hub 테이블 | 1 | 85.2 | 78.0 / 83.5 / 86.3 | 52.4 / 70.9 |
| | 2 | 84.3 | 77.0 / 83.9 / 85.4 | 52.2 / 56.9 |
| | 3 | 79.0 | 78.1 / 86.8 / 88.5 | 52.6 / 57.0 |

All in ms. Bound: under 500 ms. **Met**: the largest p95 is 87 ms, the largest cold GET 102 ms.

- The hub 테이블 is the limiter. Its 4,233 users come back as whole items, so the answer is 2.4 MB, and the GET is about
  26 ms above the service (78 against 52 ms median). Inferred, not split: that gap is writing and gzipping the JSON.
  The page shows each user as one row, so a slimmer user entry would shrink it, if it is ever needed.
- The service's own time grows with the items read (20 ms for 13, 30 for 80 plus 331 children, 52 for 4,240). Its
  phases were not timed one by one.

### In the browser

`perf.spec.ts` (@perf) serves each answer from the file the timing test writes and times navigation start to the page
on screen (`spec:first-section`, after the next paint following the first render of the whole document). Chromium,
three runs:

| case | table rows drawn | run 1 | run 2 | run 3 |
|---|---|---|---|---|
| BA 요구사항 | 25 | 90 ms | 73 ms | 74 ms |
| 테이블, 300 컬럼 | 401 | 105 ms | 105 ms | 93 ms |
| hub 테이블 | 4,260 | 227 ms | 230 ms | 228 ms |

Bound: under 1,000 ms. **Met.** Sections off screen use `content-visibility: auto`, so the hub's 4,233 rows are laid
out only when scrolled near. With the GET's warm p95 the hub's page is on screen in about 0.3 s (inferred: a sum of the
two measurements, not one run). As with the 추적표, the e2e server has no seed of this shape, so the answer comes from
the file.

At 1440 px the 300-컬럼 테이블 has no horizontal scroll (`main` 1,220 px wide, the table 1,182), and its header row
stays at the top of the page while its rows scroll by (checked by a script on the same file, not by a test).

### How to run it

```bash
# About 35 s. Prints SPEC_TIMING lines (in the test's XML report) and writes server/build/spec-50k-{ba,table300,hub}.json.
IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.spec.DevSpecTimingTest -i | grep SPEC_TIMING

# The browser's part, on those files. Needs the e2e server.
cd web && npm run build && PERF=1 E2E_PORT=18180 npx playwright test e2e/perf.spec.ts -g "개발 명세"
```

## 내 할 일 (UA)

`HomeTimingTest`, on the 50,050-item seed: a new DEV in all 10 업무 takes 2,000 top-level 산출물 from the seed's
owners (spread by a hash of the id). Five 테이블 flag 60 of them each (300 `impact_flag` rows). 200 have an ASSIGNED
note, the newest 50 unread. The DEV opens 20 items and pins 5. 1-minute load average 5.0 to 7.4: other agents' builds
and suites ran beside it.

The DEV's home has four sections: 영향확인 대기 300, 내 담당 항목 2,000, 문서화 미완료 614 and 최근 본 항목 25.
After 3 warm-up reads, `GET /api/projects/{p}/home` was timed 20 times over HTTP with a signed-in session. The answer
is 31,853 bytes of JSON.

| run | p50 | p95 | max |
|---|---|---|---|
| 1 | 17 ms | 26 ms | 27 ms |
| 2 | 17 ms | 29 ms | 39 ms |

Bound: p95 under 300 ms. **Met.**

Where the time goes: each read the home makes was then run alone, 20 times after 3 warm-ups. The p50s were nearly the
same in both runs:

| read | p50 |
|---|---|
| `TodoService.todo` (확인 대기 and 영향확인 대기 by source) | 2.1 ms |
| owned items, the first 10 with the newest assignment first | 1.8 ms |
| owned items by type | 0.9 ms |
| 문서화 미완료 by type (`LiveItems.undocumented`) | 2.5 to 2.6 ms |
| 문서화 미완료, the first 10 | 2.6 ms |
| 최근 본 항목 and 고정 | 0.7 to 0.8 ms |
| the project's required fields (`TemplateService.required`) | 1.4 to 1.5 ms |

Together that is about 12 ms of the 17 ms p50. The other 5 ms or so is HTTP, the session and the JSON. This split is
inferred from the separate runs, not measured inside one request. Most of the JSON is 영향확인 대기's items, 50 per
source by five sources.

## 목록 응답 크기

The 프로그램 list of the seed above is the heaviest list: `GET /api/projects/{p}/items?type=PROGRAM` answers 8,000
rows and 133,277 links, and those links touch 18,362 distinct items. Each link used to carry both of its ends whole
(`ItemRef`: id, type, code, name, origin, status, 업무). So the answer held 266,554 copies of those 18,362 items. The
brief set three bounds: the GET at p95 under 400 ms, a gzipped body under 3 MB, and first rows in the browser under
1 s.

### What the answer was made of

`ListPayloadTimingTest` seeds the project and runs `vacuum (analyze)`. It then makes one cold GET and 20 warm GETs with
gzip, times each phase of building the answer 20 times, and measures the bytes of each part:

| part | before, plain / gzip | after, plain / gzip |
|---|---|---|
| items (8,000) | 3,954,184 / 254,655 | 3,954,184 / 254,654 |
| links (133,277) | 44,797,533 / 3,344,527 | 8,772,189 / 1,215,313 |
| ends (18,362, new) | | 1,766,843 / 191,787 |
| whole answer | 48,751,815 / 3,599,823 | 14,493,322 / 1,663,059 |

| phase, p50 | before | after |
|---|---|---|
| items read | 37 ms | 23 ms |
| links read | 548 ms | 142 ms |
| JSON | 81 ms | 31 ms |
| gzip | 72 ms | 32 ms |
| comment, attachment and impact counts | 2 ms | 2 ms |

Before the change, reading the links took three quarters of the GET:

- **The query: 416 ms in PostgreSQL, from `explain (analyze, buffers)`.**
  - It deduplicated the link ids of its two branches with a `union`, whose hash aggregate spilled to disk.
  - It joined `item` four times, for both ends and their parents.
  - It sorted 133,277 rows of 213 bytes on disk (an external merge of 28 MB).
- **Mapping the 266,554 `ItemRef`s in Java: about 133 ms.** This is inferred: the read minus the query.

### The change

- **Links name their ends by id.** Each link is now `LinkView`: id, type, fromId, toId and attrs.
- **Each end comes once.** The answer carries the ends beside the links, as `ends`. Each end is an `ItemLabel`: id, type, code and name, which is what the web shows of a link's end. The web never read an end's origin, status or 업무.
- **Every answer that carries links uses this shape:**
  - the list
  - the socket's `links` message
  - `GET /api/items/{id}/links`, now `{links, ends}`
  - the 기준선 list
- **The client puts the labels back where the links arrive** (`resolveLinks` in `web/src/api/links.ts`). The grid, the detail panel and 연결 still read `link.from` and `link.to`.

The links query lost its joins:

- **Two `union all` branches.** The first takes links from the type's items, through `link_from`. The second takes links to them from an item of another type, through `link_to`, so a link with both ends of the type comes once.
- **No dedupe and no sort.** The list's store orders its links by id. The 기준선 list sorts its links in Java, because a frozen cell lists its chips in the order the links come.
- **One query for the ends' labels** (`id = any(?)`). The same query decides whether both ends are live, parents included.
- **An empty `attrs` skips the JSON parse.** This saves 21 ms: 133,277 parses of `{}` at p50.

The labels resolved on the client match the old answer link for link. The check compared each link's type, its ends' codes, types and names, and its attrs, on both files.

### After

The server's GET, warm. The before runs started at a 1-minute load average of 3.3 to 3.8, the after runs at 3.2 to
6.0:

| run | before p50 / p95 / max | after p50 / p95 / max |
|---|---|---|
| 1 | 732 / 792 / 831 ms | 240 / 294 / 334 ms |
| 2 | 730 / 759 / 767 ms | 250 / 315 / 335 ms |
| 3 | 752 / 774 / 792 ms | 240 / 304 / 319 ms |
| 4 | 735 / 794 / 845 ms | 245 / 295 / 309 ms |

- **The GET at p95 under 400 ms: met** in these four runs.
  - `TraceMatrixTimingTest` also loads the live list, 10 warm GETs per run. Over five runs its max was 230 to 327 ms, and once 427 ms at a load of 6.0.
- **The gzipped body under 3 MB: met** at 1.66 MB.

The links are still the limiter at 142 ms of the 240. That splits as follows:

- **The query:** PostgreSQL runs it in 89 ms (39 ms for the `link_from` branch, 38 ms for the `link_to` branch). Reading its 133,277 rows over JDBC takes 101 ms.
- **The ends' labels:** 24 ms for 18,362 ends.
- **The rest:** mapping and the liveness filter (inferred).

The grid's link columns and the detail panel read every link of the list from this answer. Going further means sending
fewer links, by paging or by counting a column's links instead, and both are outside this change.

The same runs timed the other lists. The 요구사항추적표 reads its own links, so the change does not touch it:

| list | rows, links | before p50 / p95, gzip | after p50 / p95, gzip |
|---|---|---|---|
| 화면 IO 항목 | 12,000, 0 | 77–78 / 86–100 ms, 231 KB | 76–79 / 87–92 ms, 231 KB |
| 화면 | 4,000, 15,131 | 132–133 / 141–167 ms, 581 KB | 81–85 / 87–111 ms, 449 KB |
| 기준선 프로그램 (10 warm) | 8,000, 133,277 | 930 / 1,350 ms, 2.56 MB | 443–451 / 471–511 ms, 1.33 MB |
| 요구사항추적표 (HTTP GET) | | 177 / 194 ms | 173–191 / 186–209 ms |

### In the browser

`perf.spec.ts` (@perf) serves the 프로그램 answer from the file the timing test writes. It times navigation start to
the first paint that shows rows (`list:first-render`) in Chromium:

| | runs | 1-minute load |
|---|---|---|
| before | 995, 957, 973 ms; 1,043, 943, 943 ms | 3.6; 8.0 |
| after | 408, 417, 413, 405, 409 ms | 7.1 to 8.0 |

- **First rows under 1,000 ms: met.** Before the change, one run in six was over the bound.

Resource Timing splits each run into two parts, the body's arrival and the time from there to the first rows. Three
runs each:

| | body arrives through the route | then to first rows |
|---|---|---|
| before (48.8 MB) | 553–605 ms | 299–305 ms |
| after (14.5 MB) | 175–178 ms | 164–172 ms |

On the same files in Node:

- **`JSON.parse`:** 169 ms before, 47 ms after.
- **The link index:** 42 ms before. After, it is 58 ms, including the 10 ms `resolveLinks` adds.

The 20,000-row 화면 list of the load-test seed was also timed on a real server, at a 1-minute load near 8 both
times. Before: 545, 499 and 503 ms. After: 487, 454, 459, 452 and 458 ms. This change does not reach the 화면 IO list's
12,000 rows, which have no links.

### How to run it

```bash
# About 30 s with the seed. Prints HOME_TIMING lines (in the test's XML report under server/build/test-results/test/).
IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.home.HomeTimingTest

# About 40 s with the seed. Prints LIST_TIMING lines and writes server/build/list-50k-program.json.
IMPORT_TIMING_50K=1 ./gradlew :server:test --tests req.item.ListPayloadTimingTest -i | grep LIST_TIMING

# The browser's part, on that file (LIST_JSON names another). Needs the e2e server.
cd web && npm run build && PERF=1 E2E_PORT=18180 npx playwright test e2e/perf.spec.ts -g "8,000-row"
```

## 리허설: the first morning at full size

All 400 to 500 people get req on the same morning, with no pilot. `LoadTest day1` plays that morning at full size on
U1's seed and checks it against the bounds below. It found one fault, in the second 기준선, which is fixed here.

**Machine and load.** The same M1 Max (10 cores, 32 GB). The server ran with the production heap of
`dist/config/jvm.options` (`-Xms1g -Xmx4g`, G1).

- **PostgreSQL** is the Testcontainers `postgres:16` in the podman VM (4 cores, 8 GB), with `fsync=off`,
  `shared_buffers` 128 MB and `max_connections` 100. That is not a tuned server.
- **The load generator** ran on the same machine.
- **Other agents' work** did not run. The runs started at a 1-minute load average of 3.7 to 4.0, which comes from two
  processes that are always on: a vendor updater at about 45% of one core, and the podman VM with about 15 idle
  containers. During the runs the load average was 3.7 to 11.7.

### The morning

**Setup** (`--setup`, once per database, 285 s):

- Project DAY1 with 10 업무 and 3 현행 시스템.
- 500 accounts: 200 현업, 100 BA, 150 DEV, 40 VIEWER and 10 ADMIN. Everyone except an admin is in one 업무.
- U1's seed: 50,050 items and 146,225 links of the same shape.
  - The items are created over the API by the people who own them. A 현업 creates their 현업 요구사항, a BA of the
    업무 creates each BA 요구사항, and a DEV of the 업무 creates each 산출물 with its children.
- 950 현업 요구사항 are submitted before the links go in. The 900 that have a BA 요구사항 then move to 분석중.
- 300 확인요청 are open, two for each of 150 현업.
- A 착수 기준선 is taken, so the run's 기준선 is the project's second.

The seed differs from U1's in three places:

- U1 writes 화면 `content` in the 업무 that hides it. The API refuses a hidden field, so those 400 화면 have none.
- Two of the ERD 관계 are reversed duplicates, which the API refuses. That leaves 146,225 links, not 146,227.
- Each SELECT field gets one valid option.

**The run** (`--duration 10m`):

- **Sign-in.** Everyone signs in over the first 2 minutes, in random order. Each person loads `/home`, opens a socket
  and asks for the bell's count. The bell asks again after any reconnect.
- **Editing BAs.** 50 BAs edit one row every 3 s each: 25 on BA 요구사항 and 25 on 신규 테이블. Each works through
  their own share of rows in turn. Each of the 25 on BA 요구사항 asks for one confirmation 3 to 8 minutes in.
- **현업 answering.** 150 현업 work through 확인 대기. For each item they open it, mark it seen and read its flow. They
  read for 20 s to 3 minutes, then answer 확인 (4 in 5) or 보완요청.
- **Watching BAs.** The other 50 BAs keep the 현업 요구사항 list open. They are the ones who asked for the 300
  confirmations.
- **Developers.** 100 DEV keep the 프로그램 or 테이블 list open. Every 15 to 30 s each one does one of two things:
  - opens the 명세 of an item they own, or
  - clears the first 영향확인 group from the bell.

  Each moves to the other list every few minutes.
- **The home.** Everyone on the home reads it again on every bell push, as the web app does. This covers the other
  현업 and DEVs, the viewers, the admins, and the 150 현업 while they answer.
- **The 기준선.** One admin takes a 기준선 5 minutes after signing in.

Each timing is measured from the client's send to the server's reply or push:

- **Propagation.** Each edit carries its send time as the row's name, so every socket that receives it knows how long
  it took.
- **영향확인 and change notes** are timed from the same send time, kept per item.
- **반영완료** is timed from the 현업's 확인 to the moment the asking BA's list shows the 현업 요구사항 as 반영완료.

The server's own gauges are sampled every second from actuator: pool, heap, GC and CPU. `change_queue` is sampled
every 250 ms over psql: each lane's oldest row's age, and the parked rows. GC pauses are also logged in full with
`jcmd VM.log`.

### Run 3, after the fix

| | p50 | p95 | p99 | max | n |
|---|---|---|---|---|---|
| sign-in | 386 | 398 | 436 | 547 | 500 |
| `/home` | 34 | 73 | 119 | 268 | 82,577 |
| list GET 프로그램 (8,000 rows, 133,277 links) | 350 | 611 | 834 | 1,036 | 230 |
| list GET 테이블 (1,500) | 237 | 451 | 537 | 755 | 252 |
| list GET 현업 요구사항 / BA 요구사항 | 39 / 69 | 49 / 90 | 109 / 97 | 109 / 97 | 50 / 25 |
| `/spec` | 36 | 81 | 135 | 216 | 981 |
| `/todo` | 5 | 27 | 54 | 157 | 1,686 |
| flow action (확인, 보완요청, 확인요청) | 19 | 54 | 89 | 144 | 350 |
| edit propagation to the other sockets | 9.4 | 31.7 | 63.8 | 162 | 440,317 |
| 확인 to 반영완료 on the asking BA's list | 23 | 71 | 104 | 169 | 238 |
| edit to the owner's 영향확인 (IMPACT) note | 36 | 108 | 172 | 295 | 229,808 |
| inbox push, other kinds (CHANGE, CONFIRM_REQUEST, CONFIRM_RESULT) | 14 | 48 | 91 | 186 | 12,512 |
| 영향확인 확인 from the bell | 9 | 30 | 65 | 217 | 967 |
| 기준선, the project's second, under load | | | | 1,684 | 1 |

All in ms. Run 3's 1-minute load average was 4.0 at the start and 3.7 to 10.5 during the run.

**The server.**

- **Pool:** 0 active at p50 and 4 at p95, reaching 20 of 20 at times. The most requests waiting at one time was 15,
  in a single 1 s sample: the sample before it and the one after both had none.
- **Heap:** at most 774 MB used of the 1 GB committed.
- **GC:** 191 pauses, 577 ms in all over the run. Pauses were 2.5 ms at p50 and 10.2 ms at most.
- **CPU:** the server used 70% at p50 and 215% at p95, out of 1,000%. The host was 67% busy at p95.
- **PostgreSQL:** 1.4 of its 4 cores at p50 and 1.7 at p95. At most 14 backends were active, and none waited on a
  lock.

**The queue** (the oldest row's age, sampled):

| lane | p50 | p95 | p99 | max | most rows waiting |
|---|---|---|---|---|---|
| FLOW | 0 | 0 | 19 | 80 | 1 |
| IMPACT | 0 | 50 | 114 | 255 | 8 |
| NOTIFY | 0 | 16 | 30 | 130 | 4 |

The run had no parked rows.

**Errors.** There were none: no 5xx, no error answer and no disconnect. All 500 of 500 sockets were still connected at
the end. 9,058 edits were sent and acknowledged, with no BUSY and none lost. The flow had 259 확인, 66 보완요청 and 25
확인요청.

### Bounds

| bound | run 1 | run 2 | run 3 |
|---|---|---|---|
| every socket stays connected, no 5xx | **fail**: 499 of 500 (one first open refused, below) | pass | pass |
| propagation p95 < 300 ms | 38.2 | 37.6 | **31.7** |
| list GET p95 < 1 s (프로그램, the slowest) | 609 | 718 | **611** |
| `/home` p95 < 500 ms | 69.5 | 78.9 | **72.8** |
| flow action p95 < 500 ms | 63.7 | 75.3 | **53.8** |
| 반영완료 visible p95 < 2 s | 66.8 | 82.4 | **70.5** |
| IMPACT note p95 < 5 s | 108 | 119 | **108** |
| no parked queue rows | 0 | 0 | **0** |
| queue lag p95 < 2 s (IMPACT, the slowest lane) | 50 | 76 | **50** |

**Run 3 passes every bound.**

- Runs 1 and 2 were on the server before the fix. In each of them the 기준선 was the project's first.
- Run 2's p99 and max include one burst made by the load test itself (below).

### What gives first

1. **The second 기준선 (fixed).** A 150 s run on run 2's database took that project's second 기준선. Its HTTP call
   timed out after 120 s, and the copy was still running in PostgreSQL after 2 minutes 15 s, when it was cancelled.
   - **Why.** Autovacuum had analyzed `baseline_item` after the first 기준선, so every row in its statistics had
     baseline_id 1. The planner therefore took the new baseline_id for 1 row, and planned the link copy as a loop over
     both ends' copies: 50,050 × 50,050 bitmap probes of `link`.
   - **The first 기준선 never shows this.** Its tables have no statistics yet.
   - **Production would hit it.** In production, the second 기준선 comes days after the first, when autovacuum has long
     since run.
   - **The fix.** `BaselineService.create` now runs `ANALYZE baseline_item (baseline_id)` after copying the items, and
     the same on `baseline_link` after copying the links. ANALYZE counts the transaction's own rows.
   - **Its cost.** About 20 ms each. On the same data the copy then plans hash joins and takes 1.0 s.
   - **Run 3 confirms it.** Autovacuum had analyzed the 착수 기준선 first, and the second 기준선 took 1,684 ms under
     load.
   - **The quiet test.** `TraceMatrixTimingTest`'s three 기준선 take 1,215 to 1,294 ms, against 1,214 to 1,224 ms
     before.
   - **Other reads use the same estimate.** The frozen reads that join both ends' copies (the 기준선 export, a 기준선
     list's links) planned from it too. In that test the copy's 프로그램 list read 391 / 401 ms, against 443 to 451 /
     471 to 511 ms before. That is one run, and the link to the fix is inferred.
   - **The regression test.** `BaselineApiTest.aBaselineLeavesThePlannerCountingItsRows` checks that the planner's
     estimate for a new 기준선 is no longer one row.
2. **The 프로그램 list is the nearest bound.** Its p95 was 609 to 718 ms over the three runs, against a bound of
   1,000 ms.
   - **Quiet, on the same server and data:** 314 / 342 ms (p50 / p95), from 20 GETs after run 3. Load adds about 10% at
     p50 and 80% at p95.
   - **Where the slowest come from.** The slowest GETs are ones that overlap another load of the same list: two that
     began at the same moment took 708 and 1,036 ms.
   - **What is not the cause.** The pool was not short: 4 active at p95. Neither CPU was saturated: the
     server used 215% of 1,000% at p95, and PostgreSQL 1.7 of 4 cores.
   - **Inferred, not traced:** each overlapping GET pays for its own JDBC read of 133,277 links and its own gzip of
     1.3 MB, on cores shared with everything else.
   - **What would help.** The [목록 응답 크기](#목록-응답-크기) work names the way down: send fewer links. Paging, or
     counting a column's links, would both do it.
   - **One GET in 230 took over 1 s** (1,036 ms).
3. **A burst all at once fills the pool of 20.** Runs 1 and 2 ended with one burst made by the load test itself.
   - **What happened.** Every simulated user asleep across the end woke a moment before it and acted at once. In the
     same quarter second, 70 edits went out (against about 4 in a normal one), along with the developers' and 현업's
     next steps.
   - **What it did.** Up to 26 requests waited for a connection, and for about a second the edits, notes and pushes
     took up to 1.2 to 1.3 s.
   - **The load test now** stops a pause that the end cuts short (run 3).
   - **A real morning** spreads its arrivals over minutes, as the sign-in window does. Sign-in stayed at 386 ms p50
     and 547 ms max.
   - **Why it matters anyway.** A burst like this is still what the pool does worst, and the first thing to look at if
     arrivals bunch up. In run 3 the home's own bursts (below) reached 15 waiting, with each `/home` under 170 ms.
4. **The home's reads are most of the traffic.** Every bell push makes everyone on the home read it again. That was
   82,577 `/home` GETs in 10 minutes: 138 a second, and 92% of all REST requests.
   - **Where the pushes come from.** An edit of a 신규 테이블 or a BA 요구사항 notes every owner of what it reaches.
     That was 25 영향확인 notes per edit, 229,808 in all.
   - **The server keeps up.** `/home` was 73 ms at p95.
   - **If the home gets slow,** coalescing the reloads in the web app would be the first lever, for example one read
     per second of pushes. That is not done here: it changes how the home behaves.

**Run 1's refused socket.** In run 1, one person's first socket open failed with a `WebSocketHandshakeException`.

- **When.** About 113 s in, near the end of sign-in.
- **What the load test did then.** It did not retry, so that socket never connected.
- **Whether it recurred.** The load test now records the handshake's HTTP status and retries as the web app does
  (0.5, 1, 2 and 4 s, then every 10 s). Runs 2 and 3 and a 150 s sign-in run had no failed open, and the server
  logged nothing.
- **The cause is not known.** It was seen once in 2,000 sign-ins over four runs.

### How to run it

Every command needs the podman variables of [DEVELOPMENT.md](../DEVELOPMENT.md).

```bash
# 1. A server on a fresh database, with the production heap and the gauges exposed. Compile first: JAVA_TOOL_OPTIONS
#    reaches Gradle's compiler too, whose smaller -Xmx refuses -Xms1g.
./gradlew :server:testClasses :loadtest:installDist
JAVA_TOOL_OPTIONS="-Xms1g -Xmx4g" ./gradlew :server:bootTestRun \
  --args="--spring.profiles.active=e2e --server.port=18180 --management.endpoints.web.exposure.include=health,metrics"

# 2. Once per database: project DAY1, its 500 accounts (d1biz000.., password Passw0rd!day1), U1's seed over the API,
#    the submissions, links and 300 rounds, and a 착수 기준선. About 5 minutes. --duration 0s stops after setup.
./gradlew :loadtest:run --args="day1 --base http://127.0.0.1:18180 --admin admin:<admin password> --setup --duration 0s"

# 3. The run, 10 minutes. --db is the Testcontainers PostgreSQL (its port from `podman ps`) for the queue samples;
#    --out writes every sample as CSV. Prints the table and each bound, and exits 1 on a failed bound.
./gradlew :loadtest:run --args="day1 --base http://127.0.0.1:18180 --admin admin:<admin password> \
  --db postgresql://test:test@127.0.0.1:<port>/test --out $PWD/build/day1"

# Every GC pause, beside the actuator's totals:
jcmd <server pid> VM.log output=file=gc.log what=gc decorators=uptime,level,tags
```

`--duration` and `--signin` (default 120 s) shorten a run. A run changes the database: run the setup again on a fresh
database before comparing numbers.

### Earlier runs, again on the quiet machine

These are two earlier measurements, run again after the fix with nothing else running.

**[요구사항추적표](#요구사항추적표).** One `TraceMatrixTimingTest` run, at a 1-minute load average of 3.5 to 3.9:

- **The GET:** 280.6 ms cold. Warm, it was 177.4 / 206.9 / 209.5 ms (p50 / p95 / max).
- **Before:** 276 to 318 ms cold, and 171 to 175 / 191 to 210 ms warm.
- **The 기준선 in the same test:** 1,215, 1,280 and 1,294 ms. That is the fix's two ANALYZEs.

**[Phase 1](phase1.md)'s 500 sockets with 50 editors.** Two runs of 120 s on a fresh server with the default heap. This
is the same setup as Phase 1's (`--setup --users 500 --seed 20000`, then `--users 500 --editors 50 --duration 120s`):

| run | load at start | p50 | p95 | p99 | max | |
|---|---|---|---|---|---|---|
| Phase 1, final | | 19.1 | 38.0 | 45.1 | 75.7 | |
| 1 | 3.8 | 17.9 | 35.8 | 43.1 | 67.2 | 500 of 500 connected, 3,000 edits, 0 lost, 0 errors |
| 2 | 4.0 | 16.8 | 35.7 | 43.9 | 69.8 | the same |

All in ms. The p95 is within 10 ms of 38 ms in both runs.
