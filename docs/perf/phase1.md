# Phase 1 performance

Spec 6.14 asks for 500 concurrent users, a 20,000-row list drawn in under 1s and filtered in under 200ms, and edits
reaching every viewer quickly. This page records the runs that check it (Task 18b) and the measured follow-ups from
earlier tasks.

**Machine:** Apple M1 Max (10 cores), 32 GB, macOS 26.6.2, PostgreSQL 16.14. The server, PostgreSQL and the load
generator ran on this one machine, so the generator's own work is in every number.

## Plan

| date | server spec | users | rows | first render | filter | p50 | p95 | p99 | pass |
|---|---|---|---|---|---|---|---|---|---|
| 2026-11-25 (before the fixes below) | M1 Max, 32 GB, PG 16.14 | 500 | 20,000 | 483–567 ms | 3.5–4.2 ms | 13.4 ms | 47.8 ms | 60.4 ms | yes, but presence sent 187 MB/s |
| 2026-11-25 (carries fixed) | M1 Max, 32 GB, PG 16.14 | 500 | 20,000 | 445–496 ms | 3.8–4.7 ms | 18.4 ms | 36.2 ms | 43.8 ms | yes |
| 2026-11-25 (final: hashing bounded too) | M1 Max, 32 GB, PG 16.14 | 500 | 20,000 | 428–521 ms | 3.6–3.9 ms | 19.1 ms | 38.0 ms | 45.1 ms | **yes** |

- p50/p95/p99: propagation of an edit, from the editor's send to each other socket's receipt (1,500,000 receipts:
  50 editors, one edit every 2s each for 120s, 500 sockets). 500 of 500 sockets stayed connected; 0 disconnects,
  0 errors, 3,000 edits sent and acked, none lost. First render and filter: three runs of the perf spec each.
- Bounds: every socket connected, no error, propagation p95 under 300 ms; first render under 1,000 ms; filter under
  200 ms.

### How to run it

Every server command needs the podman variables of [DEVELOPMENT.md](../DEVELOPMENT.md).

```bash
# 1. A server on a fresh database, with the pool gauges exposed (the load test does not need them; the pool numbers do).
./gradlew :server:bootTestRun --args="--spring.profiles.active=e2e --management.endpoints.web.exposure.include=health,metrics"

# 2. Once per database: users load001..load500 (BA in 증거금, password changed) and 20,000 screens.
#    --duration 0s stops after setup and seed.
./gradlew :loadtest:run --args="--base http://127.0.0.1:18080 --admin admin:<admin password> --setup --users 500 --seed 20000 --duration 0s"

# 3. The run: everyone signs in and opens the list's socket, 50 of them edit for 120s. Exits 1 on a failed bound.
./gradlew :loadtest:run --args="--base http://127.0.0.1:18080 --users 500 --editors 50 --duration 120s"

# 4. First render and filter of the 20,000 rows in Chromium (left out of the default e2e run).
cd web && PERF=1 npx playwright test --grep @perf
```

The final run printed:

```
[13:21:34] signed in 500 users in 38,187 ms
[13:21:34] opened 500 sockets (hello, sub, focus) in 432 ms
connected        500 of 500
disconnects      0
errors           0
edits sent       3000 (acked 3000, busy answers 0, resent 0, lost 0)
propagation      p50 19.1 ms  p95 38.0 ms  p99 45.1 ms  max 75.7 ms  (1,500,000 receipts)
edit ack wait    p50 20.6 ms  p95 39.1 ms  max 75.4 ms
ws received      8.84 MB/s in all over 120s: ack 0.003 MB/s, items 7.906 MB/s, presence 0.931 MB/s
PASS
```

Signing 500 users in took 23s with every core hashing passwords, and takes 38–40s with hashing bounded to half the
cores (below); opening the 500 sockets takes 0.3–0.4s.

### The morning sign-in

500 users signing in at once is the normal start of a day, and the users already in must keep their first screen
under 1s while it happens. Measured with 20 signed-in users loading the 20,000-row list every second while 500 others
sign in, 50 at a time (`--watchers`, below):

| | every core hashing | hashing bounded to 5 of 10 cores |
|---|---|---|
| list loads of the signed-in users | p50 3,544 ms, p95 4,847 ms, max 4,945 ms (160) | p50 267 ms, p95 376 ms, max 514 ms (806) |
| signing the 500 in | 24.7s | 40.3s |
| server CPU (1,000% is every core) | 470–920%, over 770% in 22 of 25 seconds | 450–580% |
| connection pool | 20 active, 20 waiting | at most 2 active, none waiting |

The cause, from two thread dumps 8s and 14s into the burst: all 10 carrier threads of the virtual threads were inside
`BCrypt.encipher`. A bcrypt hash at strength 12 keeps a core busy for about a quarter second, and a virtual thread keeps
its carrier while it computes. 19 virtual threads inside the JDBC driver had their answer back and were ready to run,
the list's reads among them, but no carrier was free, so they kept their connections; 11 to 14 more waited for a
connection. Signing in holds no connection while it hashes: the pool filled with requests that could not run.

`BoundedPasswordEncoder` lets at most half the cores hash at once (`req.security.password.hash-concurrency`, 0 for half
the cores); a caller beyond that waits parked, off any carrier. Every hash goes through it: sign-in, password change,
user creation. The dumps of the bounded run show 5 carriers hashing and the others free; signing in takes longer, as
the bound allows.

```bash
# --setup with --watchers creates the watchers too (load501..load520 here).
./gradlew :loadtest:run --args="--base http://127.0.0.1:18080 --admin admin:<admin password> --setup --users 500 --watchers 20 --seed 20000 --duration 0s"
./gradlew :loadtest:run --args="--base http://127.0.0.1:18080 --users 500 --watchers 20 --editors 0 --duration 1s"
```


## Carries

Measured follow-ups from earlier tasks. A missed bound was fixed test-first, and the fix measured again.

| item | setup | measured | bound | verdict |
|---|---|---|---|---|
| 1. Presence bandwidth | the plan run: 500 sockets on one list, 50 editors moving their focus to each cell they edit | before: 187.4 MB/s of presence (every flush sent the whole 500-user array to all 500 sockets), propagation p95 47.8 ms. After: 0.93 MB/s, p95 36.2 ms | ≤ 2 MB/s, p95 < 300 ms | **fixed**: a flush sends who joined, moved and left; a socket that has just subscribed gets the whole list |
| 2. Hikari pool | the plan run, active and pending sampled every 50 ms | pool 10: once signed in, 2 active at most (one second at 7 active, 3 waiting, as the 500 sockets opened); the sign-in burst 10 active, 31 waiting. Pool 20: once signed in, 2 at most, none waiting; the burst 20 active, 21 waiting. Signing in took 23.1–23.5s at either size (bcrypt bound). With hashing bounded (the morning sign-in, above): at most 1 active while signing in, 6 as the sockets open, none waiting | record, choose | `maximum-pool-size: 20` in both application.yml; INSTALL.md notes PostgreSQL's default `max_connections` 100 covers it |
| 3. 50,000-row import beside editors | 50,000 screens, 20,000 programs; 250 users on screens (20 editing), 250 on programs (30 editing); the import UPDATEs every screen's name 110s into a 150s run; a reader GETs both lists every 500 ms | before: the import's `reload` made all 250 screen viewers load the 50,000 rows at once: the reloads took 16.9s (p50) to 28.7s, program edits p95 13.3s, reads up to 18.2s. After: reloads 836–857 ms, program edits p95 28.6 ms, reads during and after the commit ≤ 554 ms; screen edits 0 BUSY, 0 lost, worst wait 6.0s (below) | other lists p95 < 300 ms; GET < 1s; BUSY or a wait, never a lost edit | **fixed**: overlapping loads of one list share one read and one gzip |
| 4. Ack of a 2,000-row paste | 20,000-row store, 2,000 creates acked (Vitest, `performance.now()`, median of 7) | the store alone 13.4 ms; with the grid's undo listener 54.5 ms (`UndoStack.remap` walked the stack once per row). After: 13.0 ms | < 50 ms | **fixed**: undo puts all acked ids into its groups in one pass when next read |
| 5. ITEM_REF ids and 연결 count per remote edit | 20,000 rows with an ITEM_REF column, 2,000 labels cached, 2,000 links; one row changed per step | median 0.85 ms, p95 1.33 ms (refIds 0.43, label refresh 0.04, the drawer's link filter 0.03) | < 4 ms | met |
| 6. Comment queries | 10 projects of 50,000 screens, each with 10,000 open threads holding one comment (520,000 items, 110,000 threads and comments in all); `explain (analyze, timing off)`, median of 20 after one warm-up | before: open-thread counts 66.8 ms (a parallel seq scan of every project's items), 2-character comment search 111 ms (a comment_pkey walk through 90,050 comments of other projects). After: counts 14.3–17.4 ms by `comment_thread_open (project_id, item_type, item_id)`; a 1–2 character search 0.1 ms (every comment matches) to 4.6 ms (none does) by `comment_project (project_id, id)` (10 projects of 10,000 comments, the searched one the oldest); 3 or more characters by the trigram index as before: rare text 0.3 ms, text most comments hold 98 ms | an index condition on the project, < 20 ms at ten projects | **fixed** for the counts and 1–2 characters: a thread carries its item's project and type, a comment its thread's project (V13). **Open**: 3 or more characters that most comments hold |
| 7. Counts of a child list | 20,000 화면 IO 항목 under 2,000 screens, 10,000 with an open thread, 5,000 with a file; the list of one screen's 10 | before: 255 KB of counts (the whole type's), the two count queries 25–60 ms + 8 ms. After: 127 B, 0.08–0.24 ms + 0.03–0.09 ms, the GET 4.7 ms median (37.1 before) | count part < 50 ms and < 100 KB | **fixed**: a parent-scoped list counts its own parent's children |
| 8. `liveSortKey` plan, refs by code | 7 runs of the statement in one transaction; 2,000 edits that set an ITEM_REF field by code, five times | the plan after the switch to a generic one: an item_pkey probe (`id = $3`), the same as the custom plan; `itemByCode`'s generic plan uses item_code_top on all three columns. 2,000 refs by code: 567–707 ms | < 1s | met |
| 9. Cancelled export | 20,000 rows exported; the client reads 64 KB and closes | before: one WARN line (`export aborted … AsyncRequestNotUsableException … Broken pipe`), no stack trace, nothing from Spring or Tomcat. After: one INFO line | no ERROR stack trace, at most one DEBUG or INFO line | **fixed**: a disconnected client is logged at INFO |
| 10. Test suite connections | the full `:server:test`, client connections on its PostgreSQL counted every 0.5s | 377 tests: peak 77 of its 100 (9 contexts × 4, 2 × 20, the counter itself). 382 tests: peak 45 (11 contexts × 4, the counter) | report | `IntegrationTest` sets `maximum-pool-size` 4; `SpaFallbackTest` and `StartupChecksTest` set the same |
| 11. 2-character search | 50,000 items every one of which matches, beside a project of 50,000 (ShortSearchWalkTest; one connection, median of 21 after 12 warm-up runs) | before: 105 ms (the server's API on a larger project: 164–189 ms). After: 2.8 ms | < 100 ms | **fixed**: the exact code, the code prefix and the rest are three statements, each in code order and cut at what the limit still needs (V12: `item_project_lower_code`, `item_project_code`) |

### 3. The import beside editors

The import UPDATEd 50,000 screens in one transaction of 5.9s (6.0s before the fix). Each load-test process printed
its own summary; the driver timed its reads before, during and after that transaction.

| | before the fix | after |
|---|---|---|
| screen viewers' reloads (250, all at once) | p50 16.9s, p95 27.0s, max 28.7s | p50 836 ms, p95 854 ms, max 857 ms |
| program edits (the other list): propagation | p50 10.6 ms, p95 13,283 ms, max 25.2s | p50 8.2 ms, p95 28.6 ms, p99 38.9 ms, max 108.5 ms |
| screen edits: propagation | p50 11.0 ms, p95 17,443 ms, max 29.7s | p50 8.2 ms, p95 36.6 ms, p99 3,876 ms, max 6,038 ms |
| screen edits: BUSY, lost | 0, 0 (1,500 acked) | 0, 0 (1,500 acked) |
| GET screens (50,000) during / after the commit, max | 586 ms / 6,908 ms | 464 ms / 554 ms |
| GET programs (20,000) during / after the commit, max | 208 ms / 18,153 ms | 226 ms / 238 ms |
| pool after the sign-in | 275 waiting for about 30s | at most 8 active, none waiting |

The editors on the screens wait for the import's transaction: an edit of a row it holds is answered once it commits.
The worst wait was 6.0s, the length of that transaction; no edit was answered BUSY (that comes after 30s of retries, and a
client resends it after 3s with the same op id) and none was lost. A reload now reads the 50,000 rows once for everyone who
asked while no read was running, and once more for those who asked during that read: two reads and gzips (about
400 ms each) in a row.

Before the commit, the driver's reads peaked at 4.7s (screens) and 2.4s (programs), before the fix as well (3.1s,
1.8s). They fell in the first 25s, while 500 users signed in at once; that was the only time the pool queued (68
waiting at the peak, at 20 connections). That is the morning sign-in above, since fixed by bounding password hashing.

Method: two load-test processes (`--users 250 --editors 20` on SCREEN; `--first-user 251 --users 250 --editors 30
--type PROGRAM --field fields.source_path`) and a driver that uploads and previews a 50,000-row workbook (code and a
new name) through `/api/projects/{p}/imports`, commits it at a set time and GETs both lists every 500 ms. The load
test loads a list again whenever its socket is told `reload`, as the web client does.

### 6. Comment queries

Before, a thread knew its project but not its list, and a comment neither, so both queries read every project's rows
and grew with the database, not the project: with two projects the counts took 21.8 ms and the search 13.2 ms, with
ten 66.8 ms and 111 ms. Indexes alone did not help: the counts still had to find the list's items to know which threads
were its own, and a comment's project was one join away.

V13 copies an item's project and type onto its threads, and a thread's project onto its comments, by triggers when a
row is written (an item never changes project or type, and nothing moves a thread or a comment). Then:

- Open-thread counts take the list's open threads from `comment_thread_open (project_id, item_type, item_id) where
  resolved_at is null` by project and type, each item by its key and each thread's live comment by one probe: 10,000
  threads in 14.3–17.4 ms at ten projects, as at one. A child list probes the same index on all three columns, once per
  child (0.25 ms for 10 children).
- A search of one or two characters, which most comments hold and no trigram index serves, filters on the comment's
  own project and walks `comment_project (project_id, id) where deleted_at is null` newest first until the limit, as
  the short item search walks codes. With 10 projects of 10,000 comments and the searched project the oldest: 0.1 ms
  when every comment matches; text none of them holds reads the project's 10,000, 4.6 ms. The statement before took
  98 ms there (a walk of every project's newer comments).
- Three or more characters keep the statement as it was, on the thread's project, from the trigram index: rare text
  0.3 ms. Text of three or more characters that most comments hold still walks every project's comments: 98 ms for the
  oldest project of ten, 0.1 ms for the newest. Filtering on the comment's own project serves it in 0.1 ms, but then
  the planner walks whenever ANALYZE overestimates rare text: the full suite once got 303 rows for 10
  (`SearchServiceTest.commentSearchCanUseTheTrigramIndex` failed), so this part is open.

`CommentScopeTest` and `CommentSearchScopeTest` pin both plans' index conditions on the project.

### 10. Test suite connections

The full suite (377 tests in 57 classes, 8 minutes) peaked at 77 client connections on the suite's PostgreSQL, whose
`max_connections` is 100. It starts 11 Spring contexts and keeps every one open to the end (the test context cache),
and each pool opens all its connections:

- 9 contexts extend `IntegrationTest` and hold 4 each: 36.
- `SpaFallbackTest` and `StartupChecksTest` import `TestcontainersConfig` without `IntegrationTest` and kept the
  application's 20 each: 40.
- The counter's own `psql`: 1.

Those two now set `IntegrationTest.TEST_POOL` (4) on their `@SpringBootTest` too. The suite (382 tests in 60 classes,
8 minutes, 11 contexts) then peaks at 45: 11 × 4 and the counter. A new test context adds 4, if it sets the pool;
a standalone `@SpringBootTest` that does not adds 20. The pool is set in the tests, not in `TestcontainersConfig`,
because `bootTestRun` (the e2e and load-test server) starts with `TestcontainersConfig` too and must keep the
production pool.
