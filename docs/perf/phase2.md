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
