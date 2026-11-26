# Phase 3 performance

Phase 3 gives managers and BAs a 현황 page and a 주간 보고 built from req's own history (V2). This page records how
long they take on the 50,050-item project with 26 weeks of history.

**Machine:** Apple M1 Max (10 cores), 32 GB, macOS 26.6.2, Gradle's JDK 25 toolchain, PostgreSQL 16 (Testcontainers
`postgres:16`). The server, PostgreSQL and the client ran on this one machine. Other agents' builds and test suites ran
beside every run; the load average is in each table.

## 현황 and 주간 보고

`StatusTimingTest` (only with `IMPORT_TIMING_50K=1`) seeds U1's project (`ProjectSeed`: 10 업무, 3 현행 시스템, 50,050
items) and gives it 26 weeks of history, each time spread evenly over the span by a hash of the row's key:

| | rows |
|---|---|
| item created (`CREATE`), every item | 50,050 |
| link added (`link.*`, one row per end), every link | about 146,000 × 2 |
| other edits the reports skip (`name`, 10 per item) | 500,500 |
| 현업 and BA 요구사항 moved through their statuses (`status`), each move | 2,300 |
| 영향확인 raised (`impact_raise`) on 3,000 프로그램, a third of them cleared (`EVENT impact`) | 3,000 + 1,000 |
| open 확인요청 (`confirm_round`) | 300 |

That is 846,290 `item_history` rows for the project. Then `vacuum (analyze)` on the tables read.

Each line is 20 timed GETs after 3 warm-ups, as the admin, with the client's wall time. The workbook is three
downloads. Bounds: GET /status p95 under 500 ms, GET /status/weekly p95 under 1 s, the workbook under 5 s; the test fails
above them.

| run | GET | p50 | p95 | max | bytes | load average |
|---|---|---|---|---|---|---|
| 1 | /status (every 업무, 8 weeks) | 194 | **231** | 306 | 19,673 | 4.08 to 3.99 |
| | /status?biz (one 업무) | 195 | **206** | 237 | 2,495 | 3.99 |
| | /status?weeks=26 | 250 | **280** | 324 | 20,878 | 3.91 to 3.76 |
| | /status/weekly (last week, every 업무) | 63 | **69** | 71 | 325,111 | 3.76 |
| | /status/gaps/UNDOCUMENTED?type=SCREEN | 159 | **205** | 212 | 5,389 | 3.76 to 4.02 |
| | /status/weekly/export (3 runs) | 188, 152, 137 | | | 651,595 | 4.02 |
| 2 | /status (every 업무, 8 weeks) | 198 | **234** | 327 | 19,989 | 3.97 to 4.13 |
| | /status?biz (one 업무) | 196 | **231** | 336 | 2,811 | 4.13 to 4.04 |
| | /status?weeks=26 | 256 | **283** | 294 | 21,194 | 4.04 to 4.20 |
| | /status/weekly (last week, every 업무) | 62 | **68** | 77 | 324,951 | 4.20 to 4.18 |
| | /status/gaps/UNDOCUMENTED?type=SCREEN | 157 | **201** | 234 | 5,419 | 4.18 |
| | /status/weekly/export (3 runs) | 193, 150, 131 | | | 650,322 | 4.18 |

All in ms. **Met** in both runs: 현황 p95 206 to 283 ms, 주간 보고 p95 68 to 69 ms, the workbook under 0.2 s. Both
runs were under load from other agents (1-minute load average about 4 on 10 cores); there was no quiet window.

Last week's totals in run 1: 새 현업 요구사항 46, 새 BA 요구사항 35, 제출 37, 반려 3, 확인완료 21, 보완요청 3, 연결 추가
5,721, 영향확인 발생 149, 영향확인 확인 56. The 연결 추가 count is high because the seed spreads all 146,000 links over
26 weeks.

- The 현황's time is the 추적표's gap lists (`TraceMatrixService.view`, about 170 ms here, as in Phase 2) and the status
  counts; one 업무 reads the same build, so it costs the same. 26 weeks add about 50 ms for the longer history read.
- The 주간 보고 reads one week of history through V25's partial index `item_history_report (changed_at) where op =
  'CREATE' or field in the counted ones`. The plan the test prints for last week:

  ```
  Hash Join (actual rows=13546 loops=1)
    ->  Bitmap Heap Scan on item_history h (actual rows=13546 loops=1)
          ->  Bitmap Index Scan on item_history_report (actual rows=13546 loops=1)
                Index Cond: ((changed_at >= '2026-11-16 00:00:00+09') AND (changed_at < '2026-11-23 00:00:00+09'))
    ->  Hash (actual rows=50050 loops=1)
          ->  Seq Scan on item i (actual rows=50050 loops=1)
  Execution Time: 33.891 ms
  ```

  The 500,500 skipped edits are not in the index, so the read does not grow with them.
- The 주간 보고's JSON is 325 KB because last week has 5,721 link rows; the page shows at most 100 per kind and 업무 and
  says the workbook holds all.
