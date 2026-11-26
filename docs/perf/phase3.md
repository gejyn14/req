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

## 비슷한 요구사항 (V1)

V1 shows a 현업 the live requirements most like the one they are writing, as they type (`GET
/api/projects/{p}/items/similar`). Two questions: which pg_trgm measure finds the near-duplicates, and whether the answer
comes back in under 150 ms (p95) on the 50,000-item seed. This page records the runs that answer both.

**Machine:** Apple M1 Max (10 cores), 32 GB, macOS 26.6.2, JDK 25.0.5, PostgreSQL 16 (Testcontainers `postgres:16`).
The server, PostgreSQL and the client ran on this one machine. **Every run was measured under concurrent load**: other
agents' Gradle builds and test suites ran beside it (the load average is given with each run).

### Which measure

`SimilarMeasureTest` (`SIMILAR_MEASURE=1`) writes the synthetic corpus of `RequirementCorpus` (seed 11) into a project
of its own through the batch path, so `search_text` is what the server computes. A topic is a 대상 (계좌 잔고, 45 of
them) and a 기능 (엑셀 다운로드, 14 of them); each requirement is one topic in its own words: a name from the 기능's
four name forms, two to four of its five sentences in some order, word choices and slots filled at random, now and then
a sentence any requirement may say. Requirements of one topic are near-duplicates; every other one shares its 대상 or its
기능 with many, which is what makes the corpus hard. A third of the requirements are BA 요구사항.

- 680 requirements: 60 duplicated topics written 2 or 3 times (every third one 3 times), one more requirement of each
  written as the query, and 30 queries on a topic nobody wrote.
- Each query is scored three times, as the 현업 writes it: its name alone, its name and first sentence, and whole (name
  and body, 100 to 300 characters).
- For every live requirement, pg_trgm's `similarity`, `word_similarity` and `strict_word_similarity` of the query to
  the requirement's `search_text`, and `similarity` and `word_similarity` of the query's name to the requirement's name.
  `%` is `similarity` above `pg_trgm.similarity_threshold` (0.3), so the threshold rows below cover it.

**top 3 any**: queries with a duplicate among the first 3. **all**: queries with every duplicate among the first 3.
**MRR**: mean reciprocal rank of the first duplicate.

| measure | name: any / all / MRR | name + 1st sentence | whole |
|---|---|---|---|
| `similarity` (text) | 0.87 / 0.32 / 0.78 | 0.62 / 0.08 / 0.45 | 0.47 / 0.03 / 0.35 |
| `word_similarity` (text) | 0.75 / 0.30 / 0.75 | 0.42 / 0.12 / 0.42 | 0.40 / 0.03 / 0.34 |
| `strict_word_similarity` (text) | 0.73 / 0.32 / 0.74 | 0.43 / 0.12 / 0.41 | 0.40 / 0.03 / 0.34 |
| `similarity` (name to name) | 0.83 / 0.50 / 0.80 | 0.83 / 0.50 / 0.80 | 0.83 / 0.50 / 0.80 |
| `word_similarity` (name to name) | 0.73 / 0.32 / 0.73 | 0.73 / 0.32 / 0.73 | 0.73 / 0.32 / 0.73 |
| max(name, text) | 0.83 / 0.50 / 0.80 | 0.83 / 0.50 / 0.80 | 0.78 / 0.37 / 0.74 |
| 0.7 name + 0.3 text | 0.85 / 0.52 / 0.81 | 0.85 / 0.53 / 0.80 | 0.87 / 0.58 / 0.84 |
| **0.5 name + 0.5 text** | **0.85 / 0.52 / 0.82** | **0.88 / 0.52 / 0.83** | **0.90 / 0.52 / 0.86** |
| 0.5 / 0.5 among the 20 nearest names | 0.85 / 0.52 / 0.81 | 0.87 / 0.52 / 0.82 | 0.90 / 0.53 / 0.86 |
| **0.5 / 0.5 among the 50 nearest names** | **0.85 / 0.52 / 0.82** | **0.88 / 0.52 / 0.83** | **0.90 / 0.52 / 0.86** |
| 0.5 / 0.5 among the 100 nearest names | 0.85 / 0.52 / 0.82 | 0.88 / 0.52 / 0.83 | 0.90 / 0.52 / 0.86 |

**Chosen: `similarity`, the mean of the name's to each name and the name and body's to each `search_text`, among the 50
live requirements whose names are nearest (`<->`).** Without a name it is the text's `similarity` alone.

- Compared whole, a growing body brings first the requirements written in the same words about another subject (the
  same 기능 for another 대상): a duplicate in the top 3 falls from 0.87 of queries at the name to 0.47 with the body
  written. The name holds the subject; averaging it with the text keeps 0.85 to 0.90 at every stage, and finds all the
  duplicates of a query in the top 3 for 0.52 of them where the text alone finds them for 0.03.
- `word_similarity` and `strict_word_similarity` are worse at every stage: a long body holds some word of nearly
  any query.
- Ranking only the 50 nearest names changes nothing measured (20 loses one query at the name and first sentence); it is
  what makes the query fast (below).

How many rows a threshold leaves (0.5 / 0.5 among 50, the query whole). **duplicates shown**: the share of all
duplicates among the 5 rows shown; **rows**: rows shown on average; **novel with rows**: queries on a topic nobody wrote
that still show a row.

| score above | duplicates shown | rows | novel with rows |
|---|---|---|---|
| 0.15 | 0.82 | 5.0 | 1.00 |
| 0.20 | 0.82 | 5.0 | 1.00 |
| 0.30 | 0.81 | 4.9 | 1.00 |
| 0.40 | 0.69 | 2.8 | 0.60 |

No threshold separates a duplicate from a requirement that only shares a 대상 or a 기능: 0.40 hides the rows of 40% of
the novel queries and also one duplicate in six (0.82 to 0.69). The list only informs (nothing blocks a save), so it
keeps recall: the floor is 0.15, which drops only rows with almost nothing in common.

The corpus is synthetic and its sentences are templated, so these numbers rank the measures against each other; they do
not predict the share a 현업 will see on real requirements.

### Timing on the 50,000-item seed

`SimilarTimingTest` (`IMPORT_TIMING_50K=1`) builds U1's `ProjectSeed` (50,050 items, 2,000 of them 현업 and BA
요구사항), writes those 2,000 as the corpus writes them (seed 3: a name, and a body of three corpus bodies), fills every
item's `search_text` from its code, name and fields (193 / 366 / 522 characters for the requirements, min / avg / max),
then vacuums and analyzes `item`. A 현업 signed in over HTTP sends `GET /items/similar?types=BIZ_REQ,BA_REQ` with a name
and a body: 100 GETs over 20 requirements being written (corpus seed 5), then 20 GETs of one whose text is at the
500-character bound. Client wall time, loopback.

| run | query | 20 requirements: p50 / p95 / max | at the bound: p50 / p95 / max | load (1 min, 10 cores) |
|---|---|---|---|---|
| 1 | every live requirement scored | 129 / **153** / 197 | 199 / **248** / 297 | 3.71 |
| 2 | the 50 nearest names (V25), then scored | 9 / **13** / 16 | 14 / **15** / 15 | 3.58 |
| 3 | same | 9 / **11** / 14 | 12 / **13** / 15 | 4.49 |
| 4 | same | 9 / **11** / 12 | 13 / **15** / 15 | 6.53 |
| 5 | same | 9 / **10** / 12 | 13 / **17** / 18 | 3.79 |

All in ms. Bound: p95 under 150 ms; the test fails above it. **Met** with V25 (runs 2 to 5); the first form missed it.

Run 5 also timed 100 GETs of the 20 bodies without their names, which score every live requirement (no name to look
up): p50 113, **p95 130**, max 190 ms. Under the bound, but close to it; it is what a 현업 who writes the body before
the name gets until a name is typed.

- Run 1 scored all 2,000 requirements: two `similarity` calls per row over texts of about 370 characters, about 110
  ms of the plan. The planner also computed the score twice (once to filter on the floor, once to sort) until the floor
  moved to Java.
- V25 is a GiST trigram index on `item.name`, partial to live 현업 and BA 요구사항. The query takes the 50 nearest names
  in a materialized CTE (`order by name <-> ?`, an index-ordered scan) and scores only those. Run 3's plan:

```
Limit (actual time=5.777..5.778 rows=5)
  CTE near
    ->  Limit (actual time=0.122..0.887 rows=50)
          ->  Nested Loop Left Join (actual time=0.121..0.884 rows=50)
                ->  Index Scan using item_req_name on item i_1 (actual time=0.112..0.549 rows=50)
                      Order By: (name <-> '...')
                ->  Index Scan using item_pkey on item p (loops=50)
  ->  Sort (top-N heapsort)
        ->  Nested Loop (actual time=0.246..5.766 rows=50)
              ->  CTE Scan on near
              ->  Index Scan using item_pkey on item i (loops=50)
Execution Time: 5.797 ms
```

- The 50 nearest names take under 1 ms; scoring them is the other 5 ms. The test checks that the plan names
  `item_req_name`.
- Without a name the query scores every live item of the types with one `similarity` each (the bodies without a name, above).
- The text bound is 500 characters because a GET's query string must fit Tomcat's 8 KB request header: 2,000 Hangul
  characters URL-encode to about 18 KB.
