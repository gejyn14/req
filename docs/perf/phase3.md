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
| 2 | the 50 nearest names (V26), then scored | 9 / **13** / 16 | 14 / **15** / 15 | 3.58 |
| 3 | same | 9 / **11** / 14 | 12 / **13** / 15 | 4.49 |
| 4 | same | 9 / **11** / 12 | 13 / **15** / 15 | 6.53 |
| 5 | same | 9 / **10** / 12 | 13 / **17** / 18 | 3.79 |

All in ms. Bound: p95 under 150 ms; the test fails above it. **Met** with V26 (runs 2 to 5); the first form missed it.

Run 5 also timed 100 GETs of the 20 bodies without their names, which score every live requirement (no name to look
up): p50 113, **p95 130**, max 190 ms. Under the bound, but close to it; it is what a 현업 who writes the body before
the name gets until a name is typed.

- Run 1 scored all 2,000 requirements: two `similarity` calls per row over texts of about 370 characters, about 110
  ms of the plan. The planner also computed the score twice (once to filter on the floor, once to sort) until the floor
  moved to Java.
- V26 is a GiST trigram index on `item.name`, partial to live 현업 and BA 요구사항. The query takes the 50 nearest names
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

## 연결 추천 (V3)

연결 추가 opens with up to eight likely other ends of the chosen link (`GET
/api/items/{id}/link-suggestions?type=&dir=&other=`), so that most links of the 추적표 take one click. Candidates are
the live items of the other end's type in the project that the link could join (not the item itself, not one it
already has this link with, not a 현업 요구사항 that already has its 원장 목표): the 50 whose names are nearest the
item's (V1's `<->`), and those linked to one of the item's neighbours (up to 200; a neighbour with more than 100 links
is a hub and counts for nothing). Each is scored with V1's measure: the mean of the name's `similarity` to its name and
of the name and text's to its `search_text` (the item's text is its 내용 or 설명). Two boosts are added: in the item's
업무, and linked to one of its neighbours. A candidate is shown when its score passes V1's floor (0.15) or a neighbour
links it; the 업무 alone brings nothing in. The ranking is in Java (`LinkRanking`), so the measure tries weights on the
same rows.

### Which boosts

`LinkSuggestMeasureTest` (`LINK_MEASURE=1`) writes `LinkCorpus` into a project of its own through the batch path, for
seeds 7, 11 and 13. A feature is a topic of `RequirementCorpus` (a 대상 and a 기능: 계좌 잔고, 엑셀 다운로드) in one of
4 업무: a 현업 요구사항, one or two BA 요구사항 that refine it, one or two 화면 and one to three 프로그램 named as
designers name them (`계좌잔고 엑셀 생성`: the 대상 now and then without its spaces), and the 대상's two 테이블 (its own
and its 이력), which every feature on that 대상 shares. True links: the 현업 요구사항 to its BA 요구사항; each BA
요구사항 to the feature's 화면, 프로그램 and 테이블; each 화면 to the feature's 프로그램; each 프로그램 to its 대상's
테이블, now and then another 대상's, and often to one of four hub 테이블 (공통 코드 and the like). One feature in five is
in another 업무 than its 대상, so its 테이블 are another 업무's. 140 features, about 830 items and 2,050 true links per
seed.

Each query is 연결 추가 on an item for one pair of types, with the item's true ends of that pair not linked yet; every
other true link is made with probability 0.6. 40 queries per pair and seed, 960 in all. **top 3** and **top 8**: the
share of queries with a true end among the first 3 and among the 8 shown. **recall 8**: the share of a query's true ends
(up to 8) among the 8 shown.

| ranking | top 3 | top 8 | recall 8 |
|---|---|---|---|
| text alone | 0.89 | 0.94 | 0.85 |
| text + 업무 (0.05, 0.1, 0.2 or 0.3) | 0.91 | 0.94 | 0.85 |
| text + neighbour 0.05 | 0.91 | 0.96 | 0.87 |
| text + neighbour 0.1 | 0.92 | 0.96 | 0.87 |
| text + neighbour 0.2 or 0.3 | 0.92 | 0.96 | 0.88 |
| text + neighbour 0.5 | 0.92 | 0.96 | 0.87 |
| text + 업무 0.05 to 0.2 + neighbour 0.1 to 0.5 | 0.93 to 0.94 | 0.96 | 0.88 |
| **text + 업무 0.1 + neighbour 0.2 (chosen)** | **0.93** | **0.96** | **0.88** |

By pair (top 3 / top 8 / recall 8):

| pair | n | text alone | + 업무 0.1 | + neighbour 0.2 | both (chosen) |
|---|---|---|---|---|---|
| 현업 → BA 요구사항 | 120 | 0.96 / 1.00 / 1.00 | 0.99 / 1.00 / 1.00 | 0.96 / 1.00 / 1.00 | 0.99 / 1.00 / 1.00 |
| BA → 현업 요구사항 | 120 | 0.98 / 1.00 / 1.00 | 1.00 / 1.00 / 1.00 | 0.98 / 1.00 / 1.00 | 1.00 / 1.00 / 1.00 |
| BA 요구사항 → 화면 | 120 | 0.85 / 0.93 / 0.88 | 0.86 / 0.93 / 0.88 | 0.89 / 0.94 / 0.90 | 0.90 / 0.94 / 0.90 |
| BA 요구사항 → 프로그램 | 120 | 0.83 / 0.93 / 0.88 | 0.85 / 0.93 / 0.88 | 0.88 / 0.96 / 0.93 | 0.90 / 0.96 / 0.93 |
| BA 요구사항 → 테이블 | 120 | 0.85 / 0.85 / 0.68 | 0.85 / 0.85 / 0.68 | 0.88 / 0.88 / 0.76 | 0.88 / 0.88 / 0.76 |
| 화면 → 프로그램 | 120 | 0.87 / 0.95 / 0.94 | 0.88 / 0.95 / 0.94 | 0.90 / 0.97 / 0.96 | 0.91 / 0.97 / 0.96 |
| 프로그램 → 테이블 | 120 | 0.99 / 0.99 / 0.54 | 0.99 / 0.99 / 0.54 | 1.00 / 1.00 / 0.57 | 1.00 / 1.00 / 0.57 |
| 화면 → BA 요구사항 | 120 | 0.83 / 0.88 / 0.85 | 0.86 / 0.88 / 0.86 | 0.88 / 0.91 / 0.89 | 0.90 / 0.92 / 0.90 |

**Both boosts are kept: 업무 0.1, neighbour 0.2.** Each helps alone and they add up: top 3 from 0.89 to 0.93, top 8
from 0.94 to 0.96.

- The 업무 boost only reorders what the text found: it lifts the top 3 (0.89 to 0.91), most for 현업 ↔ BA and 화면 → BA,
  and leaves the top 8 and recall as they were. Every weight tried gives the same numbers.
- The neighbour boost also brings in what the text misses, such as a 화면 that uses a 프로그램 the requirement already
  names. It lifts the top 8 (0.94 to 0.96) and recall (0.85 to 0.88), most for BA → 프로그램 and BA → 테이블. At 0.5 it
  loses a little recall (0.88 to 0.87).
- 프로그램 → 테이블 recall stays near 0.55 because a 프로그램's hub 테이블 share no words with it and no neighbour of the
  프로그램 links them (a BA 요구사항 does not name a hub), so neither the text nor the boost finds them.

The corpus is synthetic and its names are templated, so these numbers compare the rankings; they do not predict how
often a BA will find the right end on a real project.

### Timing on the 50,000-item seed

`LinkSuggestTimingTest` (`IMPORT_TIMING_50K=1`) builds U1's `ProjectSeed` (50,050 items, about 146,000 links, hub
테이블 used by 2,000 to 6,000 프로그램; every name is `<type> 증거금 일일 정산 내역 조회 <n>` or `<type> 계좌별 거래
<n>`, so the nearest names are a near tie), fills every item's `search_text`, then vacuums and analyzes `item` and
`link`. A BA signed in over HTTP opens 연결 추가 for every pair of types the 추적표 traces (원장 목표, 현업 and BA
요구사항, 반영 항목, 단위테스트), each way: 34 pairs, 10 items each, one warm-up per item, then 20 timed GETs per pair.
Client wall time, loopback.

| run | slowest pairs: p50 / p95 / max | all 680: p50 / p95 / max | load (1 min, 10 cores) |
|---|---|---|---|
| 1 | BA → 화면 IO 항목 39 / **47** / 48; BA → 프로그램 36 / **47** / 57 | 11 / **36** / 57 | 3.94 |
| 2 | BA → 화면 IO 항목 43 / **76** / 93; BA → 프로그램 32 / **46** / 48 | 11 / **36** / 93 | 3.93 |

All in ms. Bound: p95 under 150 ms for each pair; the test fails above it. **Met, with no migration.**

- For 현업 and BA 요구사항 the 50 nearest names come from V26's index. The other types have no name index: their 50
  nearest are a parallel scan and sort of the type's live items, about 35 ms for the 12,000 화면 IO 항목 in the plan
  below. That is most of the slowest pairs' time; the neighbour part takes about 1 ms.
- The scan grows with the type's item count. A type of 40,000 items in one project would take roughly three times as
  long, near the bound; a GiST index on `item.name` for every type (V26 without its type condition) is the fix then.

```
REQ_ITEM BA 요구사항 → 화면 IO 항목 (run 1)
Hash Left Join (actual time=35.394..38.078 rows=50)
  CTE near
    ->  Limit (actual time=34.727..36.888 rows=50)
          ->  Nested Loop Anti Join (rows=50)
                ->  Gather Merge (actual time=34.694..36.316 rows=50)
                      ->  Sort (Sort Key: (i_1.name <-> '...'))
                            ->  Parallel Seq Scan on item i_1 (actual time=0.907..32.401 rows=4000 loops=3)
                ->  Index Only Scan using link_link_type_from_id_to_id_key on link e
  CTE ends
    ->  Bitmap Heap Scan on link l (BitmapOr on link_from, link_to) (actual time=0.012..0.013 rows=1)
  ...
```

## 함께 쓰는 문서 (Y1)

Y1 lets several people write one item's document at once (`/ws/doc/{itemId}`, `req.doc`). The question: does one
document hold 50 people typing at human speed while 500 more sit on a list, and what do the log and the versions
cost? Bounds: a keystroke reaches the others in under 200 ms (p95); opening the document takes under 2 s.

**Machine:** as above (Apple M1 Max, 10 cores, 32 GB; JDK 25; PostgreSQL 16 in Testcontainers). Server, database and
client on this one machine, with other agents' builds and tests beside every run; the load average is in the table.

```bash
# 1. The keystrokes, made by the web app's own Yjs: 50 typists x 1,000 updates, one per keystroke (a backspace now and
#    then, a new paragraph every 70 characters), and the whole state every 50 keystrokes for answering compaction.
node loadtest/doc/generate.mjs doc-updates.bin 50 1000 50
# 2. A server with the CPU metric exposed, and users load001..load500 (BAs of 증거금, so all may write).
./gradlew :server:bootTestRun --args="--spring.profiles.active=e2e --server.port=18280 --management.endpoints.web.exposure.include=health,metrics"
./gradlew :loadtest:run --args="--base http://127.0.0.1:18280 --admin admin:<admin password> --setup --users 500 --duration 0s"
# 3. The run: 500 sign in and open a list's socket; 50 of them type in one new 화면's document for 5 minutes.
./gradlew :loadtest:run --args="doc --base http://127.0.0.1:18280 --data doc-updates.bin --typists 50 --idle 500 --duration 300s --dump join.bin"
# 4. How long a browser's Yjs takes to apply a join (the frames the last join received).
node loadtest/doc/generate.mjs --apply join.bin
```

Each typist sends a keystroke and its caret (an awareness update shaped like y-prosemirror's) every 150 to 450 ms:
about 3.3 keystrokes a second, a fast typist without pauses, so some 167 updates a second into one document. Relay is
from a keystroke's send to each other typist's receipt of the relayed bytes (49 receipts a keystroke); a join is a
fresh socket of user 1 from the handshake to SYNCED. The load client does not run Yjs, so a join's apply time is
measured apart, in Node with the web app's Yjs 13.6.33, on the bytes that join received.

| run | compaction | keystrokes stored | relay p50 / p95 / p99 / max | server CPU, mean (max) | join, server / apply in Yjs | load average |
|---|---|---|---|---|---|---|
| 1 | at 2,000 updates (24 kept) | 49,646 of 49,646 | 4.9 / **14.4** / 20.6 / 101.7 ms (2,432,654) | 4.9% (32.9%) | 6–22 ms, 216 KB | 7.19 to 13.70 |
| 2 | none while typing, then one | 49,656 of 49,656 | 4.7 / **14.0** / 20.2 / 93.0 ms (2,433,144) | 4.7% (27.7%) | 49,656 updates in the log: **32–51 ms**, 1.0 MB / 32–62 ms; after the compaction: **4–7 ms**, 183 KB / 3–11 ms | 8.47 to 11.07 |
| 3 | at 10,000 updates (4 kept) | 49,654 of 49,654 | 4.8 / **14.4** / 20.6 / 44.1 ms (2,433,046) | 4.3% (4.8%) | 13–15 ms, 354 KB (9,655 updates) / 12–28 ms | 9.36 to 12.67 |

CPU is the server process's share of all 10 cores, sampled every 5 s through the typing (59 samples); the maxima of
runs 1 and 2 are single samples I did not attribute. No run had a refused update, a closed socket or a lost keystroke
(every keystroke sent was acknowledged with its sequence number). **Met** with a wide margin: relay p95 14 ms, a join
with the whole 5 minutes in the log under 0.12 s with the apply.

**Database growth** (the document tables, `pg_total_relation_size`, from an empty database in run 3):

| | run 1 (at 2,000) | run 3 (at 10,000) |
|---|---|---|
| `doc_snapshot` (every version kept) | +566 KB in 5 min (24 rows, 2.2 MB before TOAST compression) | 160 KB in 5 min (4 rows, 372 KB raw) |
| `doc_update` | 1.9 MB, 4,125 rows | 3.6 MB, 19,654 rows |

- Versions grow the database: about **2 MB an hour** at 10,000 for one document with 50 people typing without a
  break (6.8 MB an hour at 2,000). A document that 2 or 3 people write grows by a version per quiet minute
  (`compact-idle`), each the size of the document.
- The log does not grow with time: a compaction deletes the updates the previous snapshot covered, so a document holds
  at most two generations of updates (here about 20,000 rows, 3.6 MB with the index; autovacuum reuses the space).

**The threshold.** A join with all 49,656 updates of run 2 still took 0.1 s, so the log's length is not what limits
compaction. What the count decides is how often a version is made: at 2,000 the 50 typists made one every 12 s,
which fills 버전 기록 with versions nobody can tell apart. `req.doc.compact-count` is now 10,000 (a version a minute in
this run, about 170 KB of updates); `compact-size` stays 1 MB for a large paste. Compaction itself did not show in
the relay times (run 3's max 44 ms with 4 compactions; run 2's 93 ms with none).

- The test's compaction answer is the whole state at the next checkpoint (every 50 keystrokes), so a snapshot may hold
  a few keystrokes not yet sent; the server accepts a state that covers more than the log, as it must for a browser
  with edits still in flight. A browser uploads exactly its own state.
- Run 2's compaction came 72 s after the typing stopped: the typists had let the earlier grants time out (30 s), and
  the next one waits `compact-retry` (60 s).
- After the typing, run 2 answered one readable-copy request (3 s quiet) and wrote one 이력 row for the document.

## 멘션 (V4a)

A body's `#` picker searches items with the top bar's search (`GET /api/projects/{p}/search?q=&comments=false&limit=8`)
after each pause in typing; its chips ask `GET /api/projects/{p}/items/refs?ids=` once for every chip of a page; each
write of a rich-text field replaces that field's `item_mention` rows (V28) in the writer's transaction.

`MentionTimingTest` (`IMPORT_TIMING_50K=1`) builds U1's `ProjectSeed` (50,050 items; every name is `<type> 증거금 일일
정산 내역 조회 <n>` or `<type> 계좌별 거래 <n>`, so a few syllables match half the project), fills every item's
`search_text`, vacuums and analyzes `item`, then over HTTP as an admin: 12 queries a writer types after `#` (one and two
syllables, part of a name, part of a code), 10 timed GETs each after one warm-up; 40 writes of a BA 요구사항's 요구사항
with 10 item chips (two sets of 10 화면 in turn, so each write replaces 10 rows) and 40 with none, after 5 warm-up rounds;
40 refs batches of 50 화면. Client wall time, loopback.

| run | picker, all 120: p50 / p95 / max | slowest query: p50 / p95 | write, no chip: p50 / p95 | write, 10 chips: p50 / p95 | refs, 50 ids: p50 / p95 | load (1 min, 10 cores) |
|---|---|---|---|---|---|---|
| before the fix below | 14 / **208** / 214 | 계좌별 210 / **214** | 8 / 9 | 9 / 11 | 2 / 2 | 5.37 |
| 1 | 7 / **45** / 46 | SCR-0 45 / **46** | 8 / 9 | 9 / **9** | 2 / 2 | 4.23 |
| 2 | 8 / **45** / 50 | SCR-0 45 / **50** | 9 / 12 | 10 / **14** | 2 / 2 | 5.06 |

All in ms. Bounds: the picker's p95 under 100 ms, and a write with 10 chips within 20 ms of one with none at p95; the
test fails past either. **Both met**, after one change to the search:

- **A query more than 1,000 live items match now orders by code**, as one or two characters already did (exact code,
  code prefix, the rest; each part a walk of the code index cut at the limit). `계좌별` matches 46,000 of the 50,050:
  scoring every match's closeness was a parallel scan of them and a sort that spilled to disk, 205 ms in `explain
  analyze`. A count read of at most 1,001 matches decides it first (`SearchRepository.matchesMoreThan`). Queries with
  fewer matches are ranked by closeness as before; with that many matches, closeness hardly tells them apart. The top
  bar's search takes the same path.
- The slowest left is `SCR-0` (4,000 matches): the count's trigram bitmap and recheck, then the code walk.
- 10 chips add about 1 ms to a write: one delete and one insert from arrays for the whole batch. The target has no
  foreign key (V28's comment says why), so the insert takes no lock on the 화면.
- `LinkSuggestTimingTest` after V4a added mentions to 연결 추천's candidates: all 680 reads p50 11, p95 32, max 119 ms
  (load 4.82), as before.

## 버전 기록 정리 (V5a)

V5a thins 버전 기록 out: every version of the last 7 days, the last of each day to 90 days, the last of each week
before, always the newest and a version a restore came from in the last 7 days (`DocThinner`, nightly at 03:20 Seoul,
50 documents a transaction). The question: what does it reclaim on Y1's load document, and does it touch the typing?

```bash
# Y1's steps 1 and 2 on port 18180, with the thinner every minute instead of nightly:
SPRING_APPLICATION_JSON='{"req":{"doc":{"thin-cron":"0 * * * * *"}}}' ./gradlew :server:bootTestRun --args="..."
./gradlew :loadtest:run --args="doc --base http://127.0.0.1:18180 --data doc-updates.bin --typists 50 --idle 500 --duration 300s"
# 200 days of history behind the document's real versions: 12 a weekday (09:00 to 17:15 Seoul), each a copy of a real
# version in turn (1,716 rows), put in with psql; the next minute's run thins them.
```

Five minutes of 50 typists made 4 versions (`compact-count` 10,000), all younger than 7 days, so thinning alone
reclaims nothing from a fresh document: the history is what a document written daily for 200 days would hold.

| | versions | stored bytes (state + state vector) | `doc_snapshot` on disk |
|---|---|---|---|
| the load document | 4 | 372,974 | 160 kB |
| with 200 days of history | 1,720 | 160,378,820 | 33 MB |
| after one run | **128** (50 of the last 7 days, 59 of days 8 to 90, 15 weeks before, 4 real) | **15,695,782** | 33 MB; 33 MB after `vacuum`; 3.3 MB after `vacuum full` |

| run | what it did | took | load average (1 min) | the typing around it (relay p50 / p95 / p99 / max, 5 min) |
|---|---|---|---|---|
| 1, after the typing | 1,592 versions of 1 document, 144,683,038 bytes | 115 ms | 6.0 | none |
| the next minute | nothing | 2 ms | 6.6 | none |
| 2, while 50 typed in another document | 1,666 versions of 1 document (run 1's 128 and a second 200-day history), 204,331,476 bytes | 23 ms | 8.7 | run 2: 3.2 / **11.8** / 17.5 / 64.3 ms |
| every other minute, 9 of them while 50 typed | nothing | 0 to 14 ms | 7 to 13 | run 1: 2.4 / **10.7** / 15.9 / 37.9 ms |

- **The rows go, the file stays.** A delete frees the rows (and their TOAST chunks) for reuse: after `vacuum` the
  table is still 33 MB, and new versions fill that space before it grows again. Only `vacuum full` (which locks the
  table) gives the space back to the disk: 3.3 MB here. Nightly thinning keeps the table from growing past its high
  mark; it does not shrink it.
- **About 90% of the stored bytes** of a document written every weekday for 200 days go: 1,720 versions to 128.
  Such a document then holds about 60 versions of its last 7 days, 59 of days 8 to 90 and one a week before: some
  160 for a year, growing by one a week.
- Run 2's second document had its 4 compactions and every keystroke stored while the thinner deleted 1,666 rows in
  another; relay p95 11.8 ms against 10.7 ms in run 1 and 14 ms in Y1. Its max (64 ms) is one sample I did not
  attribute; Y1's runs had maxima of 44 to 102 ms with no thinning.
- One transaction a page: 50 such documents would be some 80,000 deletes, 1 to 6 s at these runs' pace, the first
  night only; after that a night deletes about one day's versions a document. It locks only the rows it deletes; a
  restore mark on one of them waits for it, and the delete re-checks the mark.

## 프로세스명세서 (V5b)

V5b adds 프로세스명세서 to the 추적표 (a column of its own, and the 프로그램 it describes in its requirement's row) and
counts an empty 프로세스명세서 document as 문서화 미완료. `ProjectSeed` adds them when `SEED_PROCESS_SPECS` is set. It
adds 2,000 after the links, 20% 신규, each named by one BA 요구사항 and describing 2 to 4 프로그램 picked at random. That
is 8,010 links (2,000 `REQ_ITEM`, 6,010 `DESCRIBES`). 1,388 have a document that says something; 612 are empty. Random
프로그램 are the costly case: each one adds cells to its row, where a BA's own 프로그램 would merge into cells it has.

Each test ran alone, as above, without (A) and with (B) them, in the order A, B, A, B:

```
IMPORT_TIMING_50K=1 SEED_PROCESS_SPECS=2000 ./gradlew :server:test --tests req.matrix.TraceMatrixTimingTest --rerun -i | grep MATRIX_TIMING
IMPORT_TIMING_50K=1 SEED_PROCESS_SPECS=2000 ./gradlew :server:test --tests req.status.StatusTimingTest --rerun -i | grep STATUS_TIMING
```

추적표, 20 warm runs, p50 / p95:

| run | items read | links read | undocumented read | build | JSON and gzip | **HTTP GET** | cold GET | load (1 min) |
|---|---|---|---|---|---|---|---|---|
| A1 | 59.4 / 71.5 | 5.6 / 7.0 | 30.8 / 34.7 | 26.8 / 36.9 | 26.1 / 29.9 | **160.1 / 192.0** | 353.3 | 4.22 to 6.07 |
| B1 | 58.2 / 78.6 | 8.0 / 11.2 | 32.1 / 34.7 | 36.3 / 43.8 | 25.5 / 28.6 | **169.8 / 189.0** | 285.4 | 6.07 to 4.66 |
| A2 | 58.6 / 62.8 | 5.6 / 7.3 | 32.0 / 37.3 | 25.2 / 32.2 | 26.7 / 28.4 | **158.9 / 180.1** | 289.4 | 5.17 to 5.79 |
| B2 | 56.9 / 71.0 | 7.9 / 10.3 | 32.9 / 35.0 | 29.9 / 41.1 | 27.7 / 31.1 | **166.1 / 182.4** | 347.1 | 5.79 to 5.97 |

B's view has 52,050 items, 1,100 rows and 32,807 items named (A: 29,957). Its JSON is 6.30 MB, 747 KB gzipped (A: 5.68
MB, 662 KB).

현황, p50 / p95 / max:

| GET | A1 | B1 | A2 | B2 |
|---|---|---|---|---|
| /status (every 업무, 8 weeks) | 174 / **202** / 208 | 190 / **217** / 262 | 182 / **232** / 239 | 187 / **226** / 264 |
| /status?biz (one 업무) | 170 / **205** / 219 | 189 / **217** / 219 | 170 / **204** / 240 | 190 / **210** / 236 |
| /status?weeks=26 | 224 / **257** / 285 | 241 / **265** / 266 | 226 / **254** / 299 | 243 / **262** / 279 |
| /status/weekly (last week, every 업무) | 64 / **76** / 83 | 65 / **77** / 78 | 63 / **68** / 76 | 64 / **75** / 98 |
| /status/gaps/UNDOCUMENTED?type=SCREEN | 135 / **172** / 181 | 149 / **158** / 161 | 135 / **139** / 151 | 149 / **152** / 160 |
| /status/weekly/export (3 runs) | 190, 153, 135 | 200, 173, 184 | 193, 153, 135 | 202, 156, 143 |
| load (1 min) | 4.53 to 5.44 | 4.95 to 5.40 | 5.03 to 5.35 | 4.51 to 4.60 |

All in ms. Bound: with 2,000 프로세스명세서, p95 within 10% of the earlier numbers (추적표 191 to 210 ms in
[phase2.md](phase2.md), /status 231 to 234 ms above). **Met**: 추적표 182 to 189 ms, /status 217 to 226 ms, at a higher
load than either (4.5 to 6.1 against about 4).

- With them the 추적표 is about 6% slower at p50 than without (166 to 170 against 159 to 160 ms), for a view 11%
  bigger. The links read grows by 2.4 ms (8,010 more links of the types it reads, on about 16,500). The build grows by 5
  to 10 ms, because the rows have more cells. /status builds the same view; its p50 grows 5 to 9%.
- Both are faster than the earlier numbers because the 문서화 미완료 read got faster in V5b, from 53 to 60 ms to 31 to
  33 ms. Timed alone on this seed, 30 runs of each shape, p50:
  - **Before V5b**, an inner join on an inlined list of required keys: 53 to 56 ms. The plan builds every key array
    again for each item (`SubPlan` loops=49,000).
  - **The key lists as a `materialized` CTE**: 28 to 30 ms, the same rows.
  - **The empty-document check as `not exists (select 1 from doc ...)`**: 58 to 62 ms. The hashed subplan raised the
    plan's estimate from about 8,000 to 220,000, past PostgreSQL's default `jit_above_cost` (100,000). JIT then
    compiled 41 functions on every read. It did so whenever `doc` had rows, or had never been analyzed.
  - **As `left join doc` on its primary key** (kept): 31 to 34 ms, estimate under 9,500, no JIT. That held with `doc`
    analyzed or not, and with 0 or 2,000 프로세스명세서.
- Running `StatusTimingTest` right after `TraceMatrixTimingTest` in one Gradle run made /status 30 to 40 ms slower
  (p50 232 to 240 ms). The first test deletes its project, and the status test does not vacuum `link`, so the deleted
  rows stay in the way. That is the likely cause; it was not checked further. The tables above ran each test alone.

## 문서 댓글 (V4b)

V4b highlights each open thread on the words it was made on, as a ProseMirror decoration. The plugin draws every
highlight again from the threads' Yjs relative positions on each change y-sync applies (another person's keystroke,
an undo, the first render), and maps them through this person's own keystrokes. The panel beside the document lists
the threads in document order and reads where they are at most every 300 ms while the text changes. The question: does
that keep typing and opening fast on a long document with many threads?

```bash
# the e2e server on 18180 (any seed), then:
PERF=1 E2E_PORT=18180 npx playwright test e2e/range-comment.spec.ts --grep @perf
```

The test makes a 화면 whose document has 30 pages: each a heading, 20 paragraphs of about 90 characters and a 3-item
list, 45,945 characters in all. ba1 then makes 200 threads the way a person does: select 15 characters of every third
paragraph, Shift+F2, a body, Ctrl+Enter. That took 22 s. The steps it times, in Chromium at 1440 px:

- **Keystroke to paint.** ba1 types 300 characters into page 15 while ba2 types 300 into page 16, each one every 66 ms.
  A sample runs from a character's `beforeinput` to the frame after it: a `requestAnimationFrame`, then a message.
  The same typing is timed once before the threads exist and once with all 200 open, highlighted, and in the open
  panel. ba1's page reloads between the two.
- **Opening 문서.** From the click on the 문서 tab (from 정보) until the text, all 200 highlights and the panel's 200
  threads are on screen. The tab opens a new socket and syncs the whole document each time. 6 opens; the first is
  dropped because it also loads the tab's code.
- **A new page on `/items/{id}?tab=document`**, as the bell opens one: from navigation start until the same is on screen.

| run | keystroke, no threads: p50 / p95 / max | keystroke, 200 threads: p50 / p95 / max | 문서 tab open (5) | new page (3) | load (1 min, 10 cores) |
|---|---|---|---|---|---|
| 1 | 5.2 / 18.3 / 21.3 | 9.9 / **20.1** / 23.3 | 55 to **67** | | 6.19, 5.59 |
| 2 | 6.1 / 18.4 / 22.1 | 10.0 / **19.5** / 26.7 | 53 to **67** | 440 to 461 | 3.76, 5.63, 5.42 |

All in ms. The load column is the 1-minute load average after the typing without threads, after the typing with them,
and after the opens. Bounds: keystroke to paint p95 under 50 ms with 200 threads, and the 문서 tab open under 1 s. The
test fails past either. **Both met** with a wide margin.

- The threads add about 4 to 5 ms at p50 and 1 to 2 ms at p95. The p95 is about one frame (16.7 ms) in both cases: the
  frame a keystroke waits for costs more than the highlights do.
- Most of the added cost comes from ba2's keystrokes. Each one makes ba1's editor resolve all 200 relative positions
  again. ba1's own keystrokes only map the decorations.
- A new page takes about 0.45 s: the app, the session, the item, the document's sync and the 200 threads. That is half
  the tab's bound, though the bound is for the tab alone.
- What was not measured: a slower machine, and Korean typed through an IME (Playwright types text without a
  composition). Composition events take the same path through the editor, so the plugin's cost per change is the same.

### V4c: a thread keeps its words when they are written again

V4c moves a thread's anchor when a change of structure writes its words again (a join, a heading, a list, a restored
version, 가져오기 바꾸기). The side that made the change works out each thread's new place and saves it. Typing and
deleting inside one paragraph do no such work. The same test now also times **Backspace join / Enter**: the caret at
the start of 10 of the paragraphs that get a thread (the 100th, 105th and so on), then Backspace, which joins the
paragraph to the one above, and 150 ms later Enter, which parts them again. A sample runs from the key's `keydown`
(ProseMirror takes these keys before any input event) to the frame after it. The test times it once before the threads
exist and once with all 200. With threads, each key moves one thread and saves it, 20 saves in all.

| run | keystroke, no threads | keystroke, 200 threads | Backspace join / Enter, no threads | Backspace join / Enter, 200 threads | 문서 tab open (5) | new page (3) | load (1 min) |
|---|---|---|---|---|---|---|---|
| 3 | 6.2 / 18.1 / 26.4 | 9.5 / **21.3** / 25.6 | 6.6 / 10.5 / 14.2 | 25.5 / **32.4** / 32.7 | 48 to **64** | 430 to 460 | 4.29, 5.36, 4.11, 5.65 |
| 4 | 5.6 / 19.7 / 23.8 | 9.8 / **20.4** / 25.4 | 7.5 / 11.5 / 11.8 | 24.7 / **29.0** / 33.5 | 51 to **67** | 445 to 450 | 5.77, 5.15, 5.77, 4.90 |

p50 / p95 / max in ms, 10 cores. The load column is taken after each of the four timed steps. Other agents' builds ran
on the same machine, so loads of 4 to 6 are normal here. The V4b bounds hold, with typing and opening as before, and
the test checks that typing saved no anchor.

- A Backspace join or an Enter on a commented paragraph costs about 18 ms more at p50 with 200 threads. The side that
  made the change asks where all 200 threads were before it and where they are after it, and y-tiptap's answer walks
  every paragraph before the words. A first build asked about five times per key (the change, its save, two redraws and
  the panel), at p50 32.0 and p95 39.8 ms. Answers are now kept per document state, which leaves two passes.
- The other side draws no frame without the highlight. Until the moved anchor arrives (about 250 ms: the save, the
  comments message, the reload), it keeps the highlight on the same words as long as they occur once before the
  change and once after it. The join e2e checks this: no gap in ba1's highlight and no 원문이 지워졌습니다 in its
  panel. Before this, ba1 showed no highlight for 240 ms.
