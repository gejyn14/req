# Phase 4 performance

Phase 4 draws the 엔터티 and 테이블 lists as 논리 ERD and 물리 ERD (P4a). This page records how a large 물리 ERD
behaves in the browser, and, under 리허설 (R1), the launch day run whole on one server set up as shipped.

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

## 화면 그리기 (P4b)

Same machine and setup as above. `web/e2e/screen-drawing-perf.spec.ts` (tagged `@perf`, so only
`PERF=1 E2E_PORT=… npx playwright test e2e/screen-drawing-perf.spec.ts` runs it) makes its own 업무 and one 화면, gives it
60 IO 항목 through the list's batch path, and writes a drawing of 150 elements to the 화면's document over `/ws/doc` the
way the 그림 tab writes it (one update, then the server's ACK):

| | count |
|---|---|
| bound widgets (입력칸, 선택, 체크, 날짜, 출력 in turn), one per IO 항목, in three columns | 60 |
| free elements (버튼, 상자, 글, 표, 그림 in turn) beside them | 90 |

All 150 are in view at the fitted zoom, so all are in the DOM.

- **Open** under 1 s: navigation start to the frame in which all 150 boxes are in the DOM, measured and shown. That covers
  the page, the lazy 그림 chunk, the document's sync over `/ws/doc`, the IO 항목 list, and the first fit.
- **Drag** p95 frame under 33 ms: `requestAnimationFrame` intervals while the mouse drags one widget 40 steps out and 40
  back (85 frames). The test checks that the widget moved, not the pane.
- **Another viewer** within 300 ms: ba2 has the drawing open; ba1 nudges a chosen widget with the arrow key. The time runs
  from just before the key press to the `MutationObserver` that sees the box move on ba2's page. That is the whole trip:
  the move into the Y.Doc, the update over `/ws/doc`, the store, the relay, ba2's Y.Doc and the redraw.

| run | measure | result | load average |
|---|---|---|---|
| 1 | open, all 150 shown (first visit, then three more) | 450, 413, 414, **411** ms (max 450) | 12.43 5.78 4.76 |
| | drag, 85 frames | p50 16.7, **p95 16.7**, max 16.8 ms | 11.51 5.70 4.74 |
| | to the other viewer, 6 nudges | 66, 66, 64, 62, 67, 63 ms (**max 67**) | 11.51 5.70 4.74 |
| 2 | open, all 150 shown | 437, 429, 415, 412 ms (**max 437**) | 8.90 5.48 4.68 |
| | drag, 85 frames | p50 16.7, **p95 16.7**, max 16.8 ms | 8.90 5.48 4.68 |
| | to the other viewer, 6 nudges | 65, 62, 63, 70, 59, 63 ms (**max 70**) | 8.82 5.52 4.70 |

All three bounds hold with room: open under half of 1 s, the p95 frame one 60 Hz frame, a move on the other screen
under a quarter of 300 ms. The load average was two to three times the ERD runs' because other agents' suites ran beside.

Not covered: drawings past 150 elements, where the canvas draws only the boxes in view; and more than two viewers. A drag
sends the mover's place on awareness at most every 50 ms, so each further viewer adds at most 20 small messages a second.

## 리허설 (R1)

R1 runs the launch day all at once, at full size, on one server set up as shipped: Phase 2's day (U1's project and its
500 people) with everything Phases 3 and 4 added beside it. The load is `LoadTest day1`, extended (`DayDocs`,
`DayMorning`, `DayAdditions`, `DayPlan`); the browser probes are `web/e2e/rehearsal-perf.spec.ts`; the documents'
keystrokes are made ahead by `web/src/doc/rehearsalDay.test.ts` with the web app's own Yjs, schema and readable copy.

**Server:** the Linux bundle of `./gradlew bundle`, unpacked, with only the port, the database URL and password and the
first admin's password changed in `config/application.yml`. Its runtime is Linux x64, so Gradle's JDK 25 ran
`app/req.jar` with the bundle's `config/jvm.options` (`-Xms1g -Xmx4g`, G1) and config, plus
`--management.endpoints.web.exposure.include=health,metrics` on the command line for the pool and GC gauges. Production
password hashing, no dev seed. PostgreSQL 16.14 in podman's `postgres:16` with its defaults, as INSTALL.md leaves them
(`shared_buffers` 128 MB, `max_connections` 100), in podman's VM of 4 cores and 8 GB. The server, that VM, the load
generator of 500 people and Chromium shared the machine above (10 cores); each table gives the load average.

### The day

| | |
|---|---|
| data | Phase 2's project DAY1 (10 업무, 50,050 items, 146,225 links, 950 submissions, 300 확인요청 rounds, a 기준선), then 16,000 more 화면 (the 화면 list holds 20,000), 300 프로세스명세서, 업무 3's 논리 ERD of 200 엔터티 and 250 관계 (laid out), 업무 4's 물리 ERD of 500 테이블, 5,000 컬럼 and 450 관계 (no box placed yet: the probe's first visit lays it out), 20 drawing 화면 with 40 IO 항목 and a 그림 of 80 elements each, and 600 documents with real content (about 40 paragraphs, a table, the IO block or a step table, 4 @chips) |
| Phase 2's people, unchanged | 50 BAs edit cells every 3 s; 150 현업 answer 확인 대기; 50 BAs keep the 현업 요구사항 list open; 100 developers work the 프로그램 and 테이블 lists, 개발 명세 and 영향확인; everyone on the home reloads it 2 s after a bell push, once per burst, as the web app's `reloadGate` does; an admin takes a 기준선 |
| 50 composers | 현업 write new 현업 요구사항: a search, the name and body typed over about 70 s with the similar-items lookup after each pause, saves every 10 s, 제출 |
| co-typing | 40 hot documents with 2 to 5 typists each (140 seats; people come and go): bursts of keystrokes 300 ms apart with the caret on awareness, @chips, range comments with @mentions, replies, resolves, paragraph joins that move a thread's anchor, 버전 기록 and restores, markdown imports and exports; 20 VIEWERs reading |
| ERD | 30 people with 업무 3's 논리 ERD open; 3 moving boxes (a drag message every 50 ms, then `PUT nodes`) and 2 changing 관계; 업무 4's 물리 ERD opened cold |
| 화면 그리기 | 20 drawings, 2 editors each, a move or resize every 3 to 6 s; 10 developers renaming the drawings' IO 항목 |
| a busy morning | 검색 1 a second, 연결 추천 1 every 2 s, 현황 1 every 10 s, 주간 보고 1 every 15 s and its workbook 1 a minute, 추적표 1 every 20 s, the 멘션 picker twice per @mention |
| browser probes | once sign-in ends, an admin and a VIEWER in Chromium: (1) the 20,000-row 화면 list, (2) a hot document's 문서 tab while others type, (3) V4b's 200 threads with another typing, (4) 업무 4's 물리 ERD cold, (5) 업무 3's 논리 ERD with its movers, (6) a drawing's 그림 tab, (7) the 추적표 |

That is 3,500 /ws messages a second in and 38 out, 730 /ws/doc messages in and 385 out, and about 760 sockets on the
server (500 lists, 88 second tabs, the documents and drawings, the probes). The 500 sign in over the first 2 minutes;
the day runs 10.

### Bounds during the day

The final four days, on the bundle with every fix below: two with PostgreSQL's JIT on, two with it off (see JIT).
Each cell is the p95 of the whole run, sign-in included.

| bound | day-on-a | day-on-b | day-off-a | day-off-b |
|---|---|---|---|---|
| every socket connected, no 5xx | 500, 0 dropped, 0 5xx | 500, 0 dropped, 0 5xx | 500, 0 dropped, 0 5xx | 500, 0 dropped, 0 5xx |
| propagation p95 < 300 ms | 20.1 ms | 18.4 ms | 18.1 ms | 18.3 ms |
| BA_REQ list GET p95 < 1 s | 98.0 ms | 172.2 ms | 99.4 ms | 112.3 ms |
| BIZ_REQ list GET p95 < 1 s | 50.3 ms | 42.6 ms | 41.5 ms | 41.8 ms |
| PROGRAM list GET p95 < 1 s | 498.4 ms | 479.6 ms | 434.5 ms | 461.9 ms |
| TABLE list GET p95 < 1 s | 353.1 ms | 347.0 ms | 320.5 ms | 340.1 ms |
| /home p95 < 500 ms | 39.2 ms | 38.1 ms | 36.9 ms | 37.3 ms |
| flow action p95 < 500 ms | 37.9 ms | 36.7 ms | 36.3 ms | 36.0 ms |
| 반영완료 visible p95 < 2 s | 46.4 ms | 46.0 ms | 50.4 ms | 44.8 ms |
| IMPACT note p95 < 5 s | 83.8 ms | 78.4 ms | 78.5 ms | 82.4 ms |
| no parked queue rows | 0 parked | 0 parked | 0 parked | 0 parked |
| FLOW queue lag p95 < 2 s | 0 ms | 0 ms | 0 ms | 0 ms |
| IMPACT queue lag p95 < 2 s | 44 ms | 43 ms | 32 ms | 36 ms |
| NOTIFY queue lag p95 < 2 s | 8 ms | 8 ms | 11 ms | 7 ms |
| document open p95 < 500 ms | 19.1 ms | 15.5 ms | 16.5 ms | 18.5 ms |
| document open, reader p95 < 500 ms | 18.7 ms | 18.8 ms | 18.4 ms | 18.5 ms |
| 그림 document open p95 < 500 ms | 15.5 ms | 9.4 ms | 13.0 ms | 14.7 ms |
| co-typing relay p95 < 150 ms | 4.9 ms | 4.7 ms | 4.7 ms | 4.6 ms |
| relay to a reader p95 < 150 ms | 5.0 ms | 4.7 ms | 4.7 ms | 4.7 ms |
| 그림 move to the other p95 < 300 ms | 4.8 ms | 4.6 ms | 4.6 ms | 4.3 ms |
| 그림 drag to the other p95 < 300 ms | 1.7 ms | 1.6 ms | 1.7 ms | 1.6 ms |
| 추적표 GET p95 < 2 s | 371.9 ms | 417.9 ms | 475.2 ms | 412.8 ms |
| 현황 p95 < 500 ms | 331.9 ms | 324.9 ms | 335.0 ms | 375.7 ms |
| 주간 보고 p95 < 1 s | 361.1 ms | 222.0 ms | 120.8 ms | 179.7 ms |
| 주간 보고 workbook p95 < 5 s | 247.5 ms | 157.9 ms | 116.1 ms | 145.7 ms |
| similar items p95 < 150 ms | 23.7 ms | 22.6 ms | 21.9 ms | 21.0 ms |
| 연결 추천 p95 < 150 ms | 108.1 ms | 84.5 ms | 96.9 ms | 76.4 ms |
| mention picker p95 < 100 ms | 3.6 ms | 5.5 ms | 4.3 ms | 6.1 ms |
| ERD view GET p95 < 2 s | 32.7 ms | 29.9 ms | 18.4 ms | 27.9 ms |
| ERD drag to others p95 < 300 ms | 3.6 ms | 3.7 ms | 3.5 ms | 3.7 ms |
| ERD move to others p95 < 300 ms | 11.3 ms | 15.6 ms | 15.4 ms | 12.0 ms |
| IO 항목 edit to others p95 < 300 ms | 16.3 ms | 17.3 ms | 16.6 ms | 14.8 ms |
| no lost keystroke, every copy alike | 0 of 79,807 lost, 0 differ | 0 of 79,807 lost, 0 differ | 0 of 79,807 lost, 0 differ | 0 of 79,807 lost, 0 differ |
| every bell right at the end | 0 wrong | 0 wrong | 0 wrong | 0 wrong |
| every second tab connected | 88 of 88 | 88 of 88 | 88 of 88 | 88 of 88 |
| browser probes passed | passed | passed | passed | passed |
| no lost edit, no other error | 0, 0 | 0, 0 | 0, 0 | 0, 0 |

Every bound held in all four, most with half their room or more. The closest: the 프로그램 list GET (8,000 rows and
133,277 links, Phase 2's heaviest) at 435 to 498 ms of 1 s, a little under Phase 2's 611 ms; 현황 at 325 to 376 ms of
500; 연결 추천 at 76 to 108 ms of 150, which reads every name of the item's type to rank them. TEXT_MENTION has no bound
(see the fixes).

The browser probes, in Chromium during the same days:

| probe | bound | day-on-a | day-on-b | day-off-a | day-off-b |
|---|---|---|---|---|---|
| 1: 20,000-row list, first screen (worst of 3) | < 1 s | 569 ms | 533 ms | 641 ms | 575 ms |
| 1: sort (worse of 2) | < 200 ms | 35 ms | 34 ms | 33 ms | 37 ms |
| 1: filter | < 200 ms | 4 ms | 4 ms | 4 ms | 4 ms |
| 2: 문서 tab while others type, p95 of 12 | < 1 s | 45 ms | 43 ms | 44 ms | 43 ms |
| 3: keystroke to paint with 200 threads, p95 | < 50 ms | 21 ms | 22 ms | 21 ms | 19 ms |
| 3: another's keystroke painted, p95 | < 150 ms | 63 ms | 70 ms | 56 ms | 65 ms |
| 4: 물리 ERD first render, every box shown (worst of 3) | < 2 s | 914 ms | 819 ms | 771 ms | 812 ms |
| 4: pan and zoom frame, p95 | < 33 ms | 16.8 ms | 16.8 ms | 16.8 ms | 16.8 ms |
| 4: list edit to diagram (worst of 5) | < 300 ms | 83 ms | 82 ms | 84 ms | 70 ms |
| 5: 논리 ERD first render, every box shown (worst of 4) | < 2 s | 264 ms | 486 ms | 266 ms | 249 ms |
| 5: frames while others move boxes, p95 | < 33 ms | 16.7 ms | 16.8 ms | 16.7 ms | 16.8 ms |
| 6: drawing open, every element shown (worst of 4) | < 1 s | 515 ms | 451 ms | 464 ms | 497 ms |
| 6: drag frame, p95 | < 33 ms | 16.7 ms | 16.7 ms | 16.7 ms | 16.7 ms |
| 6: a move on the other's screen (worst of 6) | < 300 ms | 69 ms | 70 ms | 66 ms | 71 ms |
| 7: 추적표 first rows (worst of 3) | < 2 s | 746 ms | 566 ms | 555 ms | 762 ms |

The gauges, sampled every second (PostgreSQL's every 250 ms):

| | day-on-a | day-on-b | day-off-a | day-off-b |
|---|---|---|---|---|
| load average before / after (1 min) | 6.65 / 6.46 | 5.60 / 7.34 | 6.54 / 9.03 | 8.63 / 6.69 |
| load average during, p50 / max | 7.8 / 11.7 | 7.8 / 10.8 | 8.0 / 9.9 | 6.8 / 9.7 |
| /ws messages a second, in / out | 3,499 / 38 | 3,560 / 38 | 3,563 / 38 | 3,474 / 38 |
| /ws/doc messages a second, in / out | 730 / 385 | 730 / 385 | 730 / 385 | 730 / 385 |
| server sockets, p50 / max | 762 / 793 | 763 / 797 | 761 / 809 | 761 / 796 |
| server CPU p50 / p95 / max (% of 1 core) | 46 / 175 / 216 | 45 / 170 / 219 | 45 / 173 / 209 | 44 / 171 / 214 |
| server RSS max (MB) | 1,062 | 1,131 | 1,151 | 1,080 |
| heap used max (MB) | 788 | 802 | 801 | 799 |
| GC pauses: count, total, longest | 129, 583 ms, 35.0 ms | 131, 603 ms, 20.0 ms | 131, 559 ms, 15.0 ms | 130, 575 ms, 26.0 ms |
| pool active p50 / p95 / max of 20 | 1 / 4 / 20 | 2 / 6 / 20 | 1 / 9 / 16 | 1 / 3 / 20 |
| pool pending p95 / max | 0 / 45 | 0 / 20 | 0 / 0 | 0 / 35 |
| PostgreSQL CPU p50 / p95 / max (% of 1 of its 4 cores) | 93 / 127 / 162 | 90 / 128 / 188 | 88 / 123 / 173 | 87 / 123 / 179 |
| active backends max; waiting on a lock max | 14; 1 | 11; 1 | 14; 0 | 17; 0 |

- Heap and GC: G1 kept the heap under 0.8 GB of 4 with pauses of 15 to 35 ms at the longest.
- The pool filled to 20 for a second in three of the four. In day-on-b and day-off-b that was at the very end, when the
  load generator asks for all 500 bells, 50 at a time, to check them. In day-on-a it was at 481 s, when for one second
  the host's CPU went to 90% and every timing rose to about 1 s, the in-memory relays as well as the database's reads.
  Through the day it was 3 to 9 at p95.
- PostgreSQL used about 1 of its 4 cores at p50 and 1.3 at p95.

The load test prints each row's p50, p95, p99 and max; `--out` keeps every sample.

### What broke, and the fixes

Each before and after is a full-size day unless it says idle (one person, 20 GETs on the day's data after a run).

1. **A peer's caret without its ends blanked the document for everyone in it.** y-tiptap's caret plugin reads
   `cursor.anchor` and `cursor.head` of every peer each time it paints, and throws on one without them. The first
   probe runs showed a blank 문서 tab: the load generator sent `{cursor: {step}}`, but any client sending a bad caret
   (an old tab, a bug) would do the same to every reader. `DocProvider` now drops such a caret before awareness takes it
   (`withSaneCarets`); the peer still shows, without a caret.
2. **An @chip's bell (TEXT_MENTION) waited for the typing to stop.** It comes with the readable copy, which a writer is
   asked for after 3 s of quiet (`req.doc.readable-idle`). With 2 to 5 people typing in one document there was no such
   quiet: p50 25.5 s, p95 124 s. `req.doc.readable-busy` (30 s) now asks anyway that long after the oldest update not
   yet in a readable copy: p50 11.7 s, p95 26.7 s. A busy document writes one 이력 row about every 30 s.
3. **현황 p95 489 to 559 ms of 500.** Three causes, each measured alone:
   - the trend's history read was a prepared statement whose generic plan (from its sixth run) looked up 74,000
     history rows' items one by one: 136 ms, 41 ms with the week windows written into the SQL;
   - the live items' join hashed all 71,000 items as possible parents: the 추적표's items read 42 to 49 ms, 27 with
     only deleted parents joined;
   - the trend read waited for the gap lists' build; it now runs beside it.

   Idle 현황 p50 265 → 192 ms, p95 293 → 231 (the 추적표 241 → 226); on the day p95 559 → 325 to 376 ms.
4. **A restart signed everyone out.** Sessions lived in memory. In the drill on the server as shipped, every request
   after the restart answered 401 and every socket was refused; none of the 133 open documents came back in 120 s,
   and the 30,297 keystrokes typed after it never reached the server (a browser goes to the login page and drops
   them). The bundle's config now keeps sessions in `data/sessions` across a restart
   (`server.servlet.session.persistent`, INSTALL.md 5장).
5. **업무 4's 물리 ERD drew all 500 boxes and 450 lines again for list messages that changed nothing in it.** The
   diagram follows the whole project's 테이블, 컬럼 and 엔터티 lists, and on the day about 8 `items` messages a second
   came for other 업무. The pan and zoom p95 frame was 33.3 ms in 3 of the 7 days run before the fix (18 of 275
   frames past one 60 Hz frame in the last). `DiagramStore` now makes a new snapshot only when a message changed what
   the diagram shows: p95 16.8 ms in all four days above, 2 to 7 frames past one, with the same messages coming.
6. Stopping the server logged 4 stack traces: the presence tracker scheduled work on its executor after it was shut
   down. It no longer schedules once stopping.

The load generator was wrong four times, and those are fixed in it, not in req: it reloaded the home on every bell push
where the web app waits 2 s and reloads once (`reloadGate`), which filled the pool (20 of 20 at p95, 현황 p95 1,045 ms);
the JDK opened WebSockets on pooled keep-alive connections, and a handshake that spent a connection's 100th request was
refused (3 to 4 opens a run); it sent the bad caret above; and in the drill, a request or a barrier that met the server
down ended that person's day instead of going again once it was back.

### PostgreSQL JIT

PostgreSQL 16 compiles a query to machine code when its estimated cost passes `jit_above_cost` (100,000). The same day
ran four times on the same bundle, each from the same copy of the database, `jit` set in postgresql.conf:

| p95, ms | day-on-a | day-on-b | day-off-a | day-off-b |
|---|---|---|---|---|
| list GET PROGRAM | 498.4 | 479.6 | 434.5 | 461.9 |
| list GET TABLE | 353.1 | 347.0 | 320.5 | 340.1 |
| list GET BA_REQ | 98.0 | 172.2 | 99.4 | 112.3 |
| /home | 39.2 | 38.1 | 36.9 | 37.3 |
| /spec | 58.9 | 54.7 | 50.6 | 51.0 |
| search | 108.7 | 105.8 | 111.9 | 109.5 |
| document search | 55.7 | 63.6 | 63.5 | 52.5 |
| similar items | 23.7 | 22.6 | 21.9 | 21.0 |
| 연결 추천 | 108.1 | 84.5 | 96.9 | 76.4 |
| 현황 | 331.9 | 324.9 | 335.0 | 375.7 |
| 주간 보고 | 361.1 | 222.0 | 120.8 | 179.7 |
| 주간 보고 workbook | 247.5 | 157.9 | 116.1 | 145.7 |
| 추적표 | 371.9 | 417.9 | 475.2 | 412.8 |
| flow action | 37.9 | 36.7 | 36.3 | 36.0 |
| edit ack | 20.6 | 19.6 | 19.0 | 19.2 |
| edit to IMPACT note | 83.8 | 78.4 | 78.5 | 82.4 |
| propagation | 20.1 | 18.4 | 18.1 | 18.3 |
| document open, writer | 19.1 | 15.5 | 16.5 | 18.5 |
| update ack | 4.9 | 4.7 | 4.6 | 4.6 |
| PostgreSQL CPU p50 / p95 (%) | 93 / 127 | 90 / 128 | 88 / 123 | 87 / 123 |
| load average p50 / max | 7.9 / 11.7 | 7.8 / 10.8 | 8.0 / 9.9 | 6.8 / 9.7 |

Only the 주간 보고 moved: p50 122 and 108 ms with JIT, 58 and 62 without; its workbook 124 and 113 against 58 and 65.
Every other row is within the spread between two runs of the same setting. On the idle server after a day, 20 GETs
each (p50, ms):

| | jit off | jit on | jit off again |
|---|---|---|---|
| 주간 보고 | 52 | 94 | 61 |
| 주간 보고 workbook | 58 | 100 | 64 |
| 현황 | 181 | 186 | 180 |
| 추적표 | 212 | 210 | 214 |
| 프로그램 list | 245 | 245 | 246 |
| 테이블 list | 186 | 186 | 186 |

The cause is the 주간 보고's 영향확인 대기 read. With the day's 25,352 open flags its estimate is 230,094, mostly the
latest raise it looks up for each flag. JIT compiles 103 functions for it, about 40 ms (35 of them emitting code), for a
query that runs in 42 to 45 ms without. No other page measured moved. A read that passes the threshold as the project
grows is most likely the same kind: a short read over a few thousand rows, which compiling only slows.

**Kept: off.** `config/application.yml` sets it for req's own connections
(`spring.datasource.hikari.data-source-properties.options: -c jit=off`, in the jar's config too), so postgresql.conf
stays as installed; INSTALL.md 2장 says why. With the server set that way and PostgreSQL's `jit` back on, the 주간 보고
took 55 ms at p50 (20 GETs). The soak and the drill ran so.

### The soak

The same day for 30 minutes (`--duration 30m`) on the final bundle: req's connections without JIT, postgresql.conf's
`jit` on as installed. Load average 5.0 before, 8.5 at p50 during and 30.4 at the most: from 2 to 16 minutes the
machine was busy beyond the day (10 to 17 on average), and the day's timings held through it.

- All 37 bounds held: 현황 p95 361 ms, the 프로그램 list 459 ms, 연결 추천 85 ms, the 추적표 351 ms, a document's open
  35 ms, the co-typing relay 5 ms. 0 errors, none of 29,061 cell edits or 290,031 keystrokes lost, every bell right.
- 1,443,000 propagations, 367,000 co-typing relays, 713 프로그램 list GETs, 168 현황.

By 5 minutes:

| minutes | heap after a young GC, lowest / highest (MB) | GC pauses | pool active p95 / max | pool pending max | active backends max | RSS max (MB) | /ws sockets max | connections to req |
|---|---|---|---|---|---|---|---|---|
| 0 to 5 | 37 / 765 | 63 | 6 / 20 | 4 | 13 | 1,078 | 500 | 21 to 23 |
| 5 to 10 | 125 / 796 | 64 | 7 / 12 | 0 | 12 | 1,047 | 500 | 21 to 23 |
| 10 to 15 | 135 / 812 | 69 | 7 / 20 | 35 | 16 | 1,000 | 500 | 21 to 23 |
| 15 to 20 | 154 / 825 | 68 | 7 / 14 | 0 | 10 | 1,005 | 500 | 21 to 23 |
| 20 to 25 | 171 / 847 | 70 | 8 / 16 | 0 | 14 | 991 | 500 | 21 to 21 |
| 25 to 30 | 190 / 848 | 69 | 8 / 12 | 0 | 13 | 1,022 | 500 | 21 to 23 |

- **Database connections: flat.** 21 to req the whole time: the pool's 20, which Hikari keeps open from the start, and
  the load test's gauge; 22 or 23 while autovacuum worked in the database. The pool used 7 or 8 at p95 in every
  window; it filled for a second at 13 minutes, with the host at 99% CPU, and at the very end, when the load test
  asks for 500 bells 50 at a time.
- **Heap: flat after warm-up.** The highest in each window, 765 to 848 MB, is the heap just before a young collection,
  about a fifth of the 4 GB. The lowest, just after one, rose from 125 to 190 MB:
  G1 collects old regions only after a concurrent mark, which starts as the old generation nears 45% of the heap, and
  the heap never got there, so that lowest also counts old garbage no collection has looked at. A second 30-minute
  soak, the same day, ran a full collection every 5 minutes (`jcmd <pid> GC.run`) to read what is still alive:

  | minutes | 5 | 10 | 15 | 20 | 25 | 30 |
  |---|---|---|---|---|---|---|
  | live heap after a full GC (MB) | 116 | 112 | 179 | 116 | 120 | 110 |

  110 to 120 MB from sign-in to the end; the 179 at 15 minutes was work in flight at that moment, gone 5 minutes later.
  The second soak's day held all 37 bounds too (load average 4.8 before, 10.0 at the most).
- GC: 406 pauses in 30 minutes, 1.7 s in all, the longest 18 ms (68 ms in the second soak: the forced full GCs).

### The restart drill

At 6 minutes of a 9-minute day, the drill's command stops the server with SIGTERM, as `systemctl restart req` does
(Spring Boot's graceful shutdown lets requests in flight finish), starts it with the same command and returns once
`/actuator/health` answers UP. Then every socket has to come back by itself: the 500 lists, the 88 second tabs, and
every open document, each sending what its typists typed while the server was down. At the end every document is
compared with the server's copy and every bell with the server's count.

| | as shipped before | sessions kept | final bundle |
|---|---|---|---|
| stopped in, then up again in | 0.8 s, 2.9 s | 0.5 s, 3.0 s | 0.7 s, 2.7 s |
| every socket back, after the server was up | not in 120 s | 1.7 s | 2.0 s |
| requests after the restart | 401: everyone signed out | as before it | as before it |
| open documents back | 0 of 133 | 133 of 133 | 133 of 133 |
| keystrokes lost, of 68,740 | 30,297 (never sent) | 0 | 0 |
| bells wrong at the end | not checked: the check stopped at its first 401 | 0 | 0 |
| a document's reopen, p50 / p95 / max | | 239 / 440 / 735 ms | 390 / 1,296 / 1,714 ms |
| the bell count, p95 of 1,000 (sign-in and after the restart) | | 434 ms | 561 ms |
| load average, before / during max | 4.9 / 17.1 | 5.2 / 11.7 | 6.2 / 10.4 |

The middle column is the bundle with persistent sessions and the load generator's drill fixes, before the 현황, ERD,
presence and JIT changes; the final bundle has them all, and every bound of the day held in it (38 of 38, the drill's
own included). The reopen and the bell count are the slowest of the day because 500 lists, 88 tabs and 133 documents
reconnect at once to a JVM that has just started: the server's CPU reached 5.5 cores and the pool queued 106 requests
for a second. A document's reopen is timed apart from the day's opens, which stayed at 16 ms p95.

### What the numbers do not cover

- **One machine.** The server, PostgreSQL's VM, the load generator of 500 people and Chromium shared 10 cores, with a
  load average of 5 to 12 through every run. On launch day PostgreSQL may sit on its own server and the browsers on 500
  PCs; each trip then adds the office network, which loopback does not have.
- **The bundle's runtime.** The bundle carries a Linux x64 JDK; on this Mac Gradle's JDK 25 (aarch64) ran the bundle's
  jar with its `jvm.options` and config. A Windows server is checked by hand.
- **Office PCs.** Headless Chromium on an M1 Max. Edge on an office PC with integrated graphics will spend more per
  frame; the pan and zoom p95 has half its bound in room.
- **The documents' typists** are the load generator, not browsers: they send the Yjs updates the web app made ahead
  (`rehearsalDay.test.ts`) and check the server's copy against them at the end. The browser probes type in real
  editors beside them.
- **Its own day only.** 50,050 items, 20,000 화면, 600 documents, as Phase 2's project grown by Phase 3's and 4's work.
  A project past that grows the 추적표, the 현황's gap lists and 연결 추천, which read the whole project.
- **A stop that is not graceful.** The sessions are written at a graceful stop (SIGTERM, as `systemctl restart`
  sends). A crash, `kill -9` or a power cut still signs everyone out, and a document's typing not yet sent is lost. A
  Windows server stopped with `Stop-ScheduledTask` is to be checked by hand.
- **The TEXT_MENTION bell** has no bound. In a document typed into without a 3-second pause, an @chip's bell comes when
  the readable copy does: within 30 s (`readable-busy`), 27 s at p95.

### How to run it

Every podman and server-test command needs the podman variables of [DEVELOPMENT.md](../DEVELOPMENT.md). `loadtest` is
`loadtest/build/install/loadtest/bin/loadtest` after `./gradlew :loadtest:installDist`.

```bash
# 1. PostgreSQL 16 with its defaults, and the req role and database of INSTALL.md 3장.
podman run -d --name r1-pg --shm-size=1g -e POSTGRES_PASSWORD=<superuser password> -p 127.0.0.1:15480:5432 postgres:16

# 2. The bundle as shipped, its config changed only in server.port (18380 here), the database URL and password, and
#    req.admin-password. On a Mac, Gradle's JDK 25 runs the jar (the bundle's runtime is Linux x64). The first admin
#    then signs in and changes the password, as INSTALL.md says.
./gradlew bundle && tar -xzf build/dist/req-0.1.0-linux-x64.tar.gz -C <dir> && cd <dir>/req
java @config/jvm.options -jar app/req.jar --spring.config.additional-location=file:config/ \
  --management.endpoints.web.exposure.include=health,metrics

# 3. Once per database: Phase 2's setup and R1's additions, and the ids the document generator needs.
loadtest day1 --base http://127.0.0.1:18380 --admin admin:<admin password> --setup --world world.json --duration 0s

# 4. The documents' day, made with the web app's Yjs (a 35-minute plan); then each document's content, by its owner.
(cd web && R1_WORLD=../world.json R1_PLAN=../plan.bin npx vitest run src/doc/rehearsalDay.test.ts)
loadtest day1 --base http://127.0.0.1:18380 --admin admin:<admin password> --setup-docs --plan plan.bin --duration 0s

# 5. With the server stopped, a copy to start every run from; before each run, req again from it.
podman exec r1-pg psql -U postgres -c 'CREATE DATABASE req_seed TEMPLATE req OWNER req'
podman exec r1-pg psql -U postgres -c 'DROP DATABASE req' -c 'CREATE DATABASE req TEMPLATE req_seed OWNER req'

# 6. The day: 10 minutes (30 for the soak), the browser probes once sign-in ends, PostgreSQL's gauges over --db.
#    It prints every timing and the bounds, and exits 1 on a failed one.
loadtest day1 --base http://127.0.0.1:18380 --admin admin:<admin password> --plan plan.bin --duration 10m \
  --db postgresql://req:<password>@127.0.0.1:15480/req --out runs/day \
  --probe "cd web && PERF=1 E2E_PORT=18380 npx playwright test e2e/rehearsal-perf.spec.ts --reporter=list"

# 7. The restart drill: the same, and at 6 minutes a command of yours that stops the server with SIGTERM (as
#    systemctl restart does), waits for it to exit, starts it again and returns once /actuator/health is UP.
loadtest day1 ... --duration 9m --restart-at 6m --restart "<restart command>"
```
