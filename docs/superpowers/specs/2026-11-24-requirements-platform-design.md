# req: requirements and 산출물 platform for 신원장, design

Date: 2026-11-24
Status: direction approved via the demo ("이렇게 개발 시작하자", 2026-11-24); revised the same day for 문서화 focus, 연결 보기, attachments and Tauri

## 1. Intent

The company's 신원장 프로젝트 (new core ledger) manages its requirements and SI 산출물 as Excel files on a shared drive. This breaks down in two places:

- **Traceability.** The chain from a 현업 requirement to the BA requirement, then the 화면, 프로그램, 인터페이스 and 단위테스트, lives in a 요구사항추적표 that someone maintains by hand. It drifts out of date.
- **Collaboration.** One person edits a file at a time, copies diverge, and comments end up in email or the messenger.

`req` replaces this with one web platform inside the company's airgapped network. Everyone edits the same live data. Every item links to the reason it exists, and the 추적표 is computed from those links, never typed.

The platform has two jobs, and both exist so that 신원장 development can start from them:

- **Document the current 원장.** The 산출물 (화면, 프로그램, 인터페이스, 테이블, 엔터티, 프로세스 …) describe the system as it works today. Much of it moves to 신원장 unchanged, so this documentation is the development spec for most of the work. None of these lists exist yet. Teams will build them inside the platform, mostly by importing whatever Excel they have.
- **Collect new improvements.** 현업 write what they want changed, BAs turn it into precise requirements, and each requirement links to the documented items it changes or adds.

Judging each current item (유지/수정/통합/폐기) is not a goal (user, 2026-11-24).

## 2. Users

About 400–500 people use the platform at the same time.

| Role | What they do |
|---|---|
| 현업 (business users) | Write 현업 requirements, often vague. Confirm the BA's interpretation. |
| BA | Turn 현업 requirements into precise BA requirements. Own the 산출물 for their 업무. |
| 설계/개발 | Document and fill in 산출물 (화면, 프로그램, 인터페이스, 테이블, 단위테스트), linked to each other and to BA requirements. |
| 관리자 (admin) | Manage users, 업무, templates and project settings. |
| 조회 (read-only) | View and comment. |

## 3. Goals, non-goals, anti-goals

**Goals**
- Two requirement levels kept distinct: 현업 requirements, kept verbatim, and BA requirements, which are precise, many-to-many linked to 현업 requirements, and confirmed by 현업.
- 현행 원장 documentation: one list per 산출물 type describing the current 원장. Each item is marked 현행 (exists today) or 신규 (added by an improvement), and a 현행 item that an improvement touches shows as 변경 with those requirements beside it.
- All 12 산출물 types in one place: entity 목록 정의서, 논리 ERD, 단위테스트 계획서, 화면목록정의서, 프로그램목록 및 정의서, 인터페이스 목록 및 정의서, 물리 ERD, 프로세스명세서, 모듈IO 명세서, 화면 IO 설계서, 화면설계서, 요구사항추적표.
- A 요구사항추적표 generated from links that shows gaps.
- Connections on call: from any item, at any time, one click shows everything it connects to, upstream and downstream, all the way along the chain (§6.6).
- Requirements are more than text. 현업 attach whatever explains what they want (screenshots, Excel, PPT, PDF, any file) and paste images straight into the text (§6.18).
- Real-time collaboration: live cell edits in tables, co-typing in documents, and presence indicators.
- Comments on everything: rows, cells and text ranges, with threads, @mentions and resolve.
- A full WYSIWYG editor with markdown shortcuts and markdown import/export.
- Speed at scale. Tables with tens of thousands of rows must stay instant.
- Easy deployment inside the airgap.

**Non-goals (for now)**
- AI features. Claude Opus is reachable inside the airgap through AWS Bedrock, and the user wants it later, so the design must leave room for it (§6.16). Nothing AI is built now.
- Generating the 현행 lists by reading current databases or source code. This is a possible later importer (§7 phase 5).
- Email or messenger notifications. Notifications are in-app only.
- LDAP/SSO login in the first release. Local accounts come first and LDAP comes later.
- Spreadsheet formulas, free cell formatting (bold, colors, borders, merged cells, conditional formats), charts and pivot tables. Every cell holds a typed field value so tracing and export stay exact. Computed values (구분, link and attachment counts) are filled in by the system, and ad-hoc calculation happens in an Excel export.

**Anti-goals (would count as failure even if everything technically works)**
- **Bloat.** Creating a project per system or per 업무, or copying templates per team. 신원장 is one project, and 업무 are slices of it (§6.1).
- A 추적표 that someone has to maintain by hand.
- Any runtime dependency on the internet (CDN, web fonts, external auth, telemetry).
- Data that can't get back out to Excel. Deliverables are still submitted as files.
- Slow tables. If filtering 2,000 screens takes seconds, people will go back to Excel.

## 4. Constraints

- **Airgapped network.** The bundle is built outside and carried in. The per-file import limit seen before is **150MB**, so every file carried in must stay under it. Servers are available inside the airgap.
- **Backend in Java.** No Python or JavaScript on the server. The browser frontend is necessarily TypeScript. No native libraries, so only one runtime (the JDK) has to pass 보안성 검토.
- **Performance is a first-class requirement** (targets in §6.14).
- **Clients use Microsoft Edge** (Chromium). The exact version inside the airgap is unknown. My call: support Edge 120 and later until confirmed.
- **Templates vary by project and by 업무**, so 산출물 columns can't be hard-coded.

## 5. Approaches

The decision that shapes the whole system is how simultaneous editing works.

| | Approach | Trade-offs |
|---|---|---|
| **A (chosen)** | **Tables are server-authoritative with live cell sync. Documents use a browser-side CRDT (Yjs), and the Java server relays and stores the edits.** | Fast at large scale. The server can validate, filter and compute the 추적표. True co-typing in documents. Cost: two editing mechanisms to build and test. |
| B | Everything is a Yjs document, tables included. | One mechanism, tolerant of dropped connections. But the server can't read data without the browser converting it, so filtering, validation, the 추적표 and Excel export become slow or awkward. This works against performance. |
| C | Edit locks. Opening an item locks it, and others see changes when it's saved. | Simplest and sturdiest, but not the real-time co-editing the user asked for. |

The user chose A.

## 6. Design

### 6.1 Structure: one project, 업무 as slices

```
Project: 신원장
 ├─ 업무: 회계 · 자금 · 증거금 · …     (admin-defined list; a filter and an ownership scope, not a container)
 ├─ 현행 시스템: WINGS+ · …            (admin-defined list; optional tag saying which current system an item lives in)
 ├─ One list per item type for the whole project
 │    (one 화면목록, one 프로그램목록, …) — every row tagged with 업무 (and 현행 시스템 where relevant)
 └─ Templates defined once per project; each 업무 may add or hide columns (overrides, not copies)
```

- A team's "own" 화면목록 is the project-wide list filtered to their 업무. There are no per-team copies.
- The platform supports more than one project because templates vary by project, but a project is heavyweight and rare. Creating a project can copy another project's templates.
- Saved views (filter, sort, visible columns and grouping) let each person or 업무 keep their own slice without duplicating any data.

### 6.2 Data model: items, links, history

Everything a user edits is an **item** of an **item type**. Item types:

| Kind | Item types |
|---|---|
| Requirements | 원장 목표 (business goal), 현업 요구사항, BA 요구사항 |
| 산출물 (tables) | 엔터티 (with 속성 child rows), 화면 (with 화면 IO 항목 child rows), 프로그램 (with 모듈 IO 항목 child rows), 인터페이스, 테이블 (with 컬럼 child rows), 단위테스트 케이스 |
| 산출물 (documents) | 프로세스명세서, 화면설계서 |

- **Core fields** on every item: ID (human-readable, unique per item type within the project, like `REQ-B-0001` or `AC0110`; the auto prefix is configurable per item type), name, 업무, 현행 시스템, 구분 (현행 or 신규), owner, status, created/updated (who/when), and a sort key.
- **구분** is 현행 for items documented from the current 원장 (the default when a row is typed or imported) and 신규 for items an improvement adds. The list shows 변경 for a 현행 item that has at least one BA requirement linked. 변경 is computed, never stored.
- **Template fields** are defined per project and per 업무 override. They're stored in a JSON column. Field types: text, long text, number, date, single select, multi select, user, boolean, item reference.
- **Child rows** cover parent-detail 산출물. 화면 IO 설계서 is the 화면 IO 항목 rows of each 화면, 모듈IO 명세서 is the IO rows of each 프로그램, and so on. They are shown nested under the parent and also as their own flat list.
- **Links** are typed edges between items:

| Link | Cardinality | Meaning |
|---|---|---|
| 원장 목표 → 현업 요구사항 | 1:N | which goal a 현업 requirement serves (optional) |
| 현업 요구사항 ⇄ BA 요구사항 | N:M | refinement |
| BA 요구사항 → 산출물 item | N:M | the items the requirement changes or adds |
| 화면 → 프로그램, 프로그램 → 프로그램 / 테이블 / 인터페이스 | N:M | what the current 원장 calls and touches (프로그램 → 테이블 carries CRUD) |
| 엔터티 → 테이블 | N:M | logical-to-physical mapping |
| 산출물 item → 단위테스트 케이스 | N:M | what tests it |
| 엔터티 ↔ 엔터티, 테이블 ↔ 테이블 | N:M | ERD relationships (with cardinality and label) |

- The 사용·매핑 links are what make the documentation useful for development and for 영향확인: a change to a 테이블 flags the 프로그램 that touch it, and those flag their 화면.

- **History**: every change records who, when, which field, the old value and the new value. Any item can be viewed as of a past time and restored field by field. Deleted items are soft-deleted and restorable.

### 6.3 Requirement flow and statuses

- 현업 write 현업 requirements as a title, a rich-text body (images pasted inline) and attached files. What they wrote is **kept exactly as written**. BAs never edit it; they write separate BA requirements and link them.
- **현업 요구사항** statuses: 작성중 → 제출 → 분석중 (a BA picked it up) → 반영완료 (all linked BA requirements confirmed) / 반려 (with reason).
- **BA 요구사항** statuses: 작성중 → 확인요청 (sent to the linked 현업 authors) → 확인완료 / 보완요청 (with comment).
- **Changes** are always allowed, and history records every one. When an item changes, every item downstream of it (along the links in §6.2) gets an **영향확인** flag. The flag stays until that item's owner looks and clears it. A confirmed BA requirement whose text changes goes back to 확인요청.
- Everyone sees the same statuses, and the people linked to an item get in-app notifications when it changes. This is the "everyone stays on track" requirement.

### 6.4 Documenting the current 원장, then improving it

```
현행 문서화:  import or type the lists (화면, 프로그램, 인터페이스, 테이블, 엔터티) → fill template fields,
              child rows (IO 항목, 컬럼, 속성) and 사용·매핑 links → 구분 = 현행
개선:         현업 요구사항 → BA 요구사항 → linked to the 현행 items it changes (they show 변경)
              or to items it adds (구분 = 신규)
개발:         each item = its documented behaviour + the improvements linked to it + its 단위테스트
```

- Items that move to 신원장 unchanged need nothing beyond their documentation. They never go through the 현업→BA flow, which keeps them light.
- Template fields can be marked required. A list shows which rows still have required fields empty, which is how a team sees how far its 문서화 has got.
- When an improvement is written into an item's documentation, history keeps the 현행 text. A named **현행 baseline** (a frozen snapshot of the whole project, §7 phase 2) keeps it for the project as a whole.
- The WINGS 화면조사 lists (전체화면목록.xlsx, 화면설명.xlsx) are the first import presets (§6.12). Their 판정 columns are not imported.

### 6.5 The 12 산출물 and how each is presented

| 산출물 | Kind | Built from |
|---|---|---|
| entity 목록 정의서 | table | 엔터티 items (+ 속성 children) |
| 논리 ERD | diagram | 엔터티 + 엔터티 relationships; the diagram stores only box positions |
| 물리 ERD | diagram | 테이블 + 컬럼 + 테이블 relationships; positions only |
| 화면목록정의서 | table | 화면 items |
| 화면 IO 설계서 | table | 화면 IO 항목 children |
| 화면설계서 | document | one per 화면: screen images, description, embedded live view of its IO 항목 |
| 프로그램목록 및 정의서 | table | 프로그램 items |
| 모듈IO 명세서 | table | 프로그램 IO 항목 children |
| 인터페이스 목록 및 정의서 | table | 인터페이스 items |
| 프로세스명세서 | document | free document linked to requirements and 프로그램 |
| 단위테스트 계획서 | table | 단위테스트 케이스 items |
| 요구사항추적표 | generated table (read-only) | §6.6 |

- ERDs are views over the lists, so a diagram can never disagree with its list. Adding an entity in the diagram adds a row to the list, and the reverse also holds.
- Physical tables and columns have no separate deliverable in the 12. **My call:** they live as the 테이블/컬럼 list that feeds the 물리 ERD.

### 6.6 연결 보기 and the 요구사항추적표 (generated)

**연결 보기** works on any item and is always one click away: in the row's detail panel, from a cell's link chips, and from search results. It walks the links of §6.2 in both directions as far as they go, for example 현업 요구사항 → BA 요구사항 → 화면 → 프로그램 → 테이블 → 단위테스트. It shows the result as a tree grouped by item type, with each node's 구분 and status, and any node opens its own 연결 보기. Depth is unlimited by default, cycles are cut, and a depth limit can be set. The 추적표 below is the same walk, run for the whole project and flattened into rows.

- Each row is one chain: 원장 목표 → 현업 요구사항 → BA 요구사항 → 산출물 items (by type, with 구분) → 단위테스트.
- **Gap view** (the reason this table exists):
  - a 현업 requirement with no BA requirement
  - a BA requirement with no linked 산출물 item
  - a 신규 item with no requirement
  - a 변경 or 신규 item with no 단위테스트
  - items with required fields still empty (문서화 미완료), counted per 업무
  - items flagged 영향확인
- Filterable by 업무, 현행 시스템 and 구분, and exportable to Excel.

### 6.7 Table editing (server-authoritative, live)

- **Excel-like grid**: arrow and Tab navigation, typing to edit, pasting a block copied from Excel (grows rows as needed), fill-down and a fill handle that continues series (1, 2 → 3; AC0110 → AC0111; dates), multi-cell select and clear, per-user undo and redo, find and replace, column resize, reorder, hide, freeze, sort, filter and group, a 1-line/3-line row height toggle, and saved views. A BA can add a column to their own 업무 straight from the column header (added 2026-11-24 at the user's request).
- **Rendering only draws visible rows and columns**, so tens of thousands of rows stay smooth.
- **Sync**: each edit is an operation (item, field, new value, the version it was based on) sent over a WebSocket. The server validates it, applies it, records history and broadcasts it to everyone viewing that list. The UI applies edits optimistically and rolls back if the server rejects one.
- **Conflicts**: per cell, the last write wins, and the overwritten value stays in history. Presence shows who is viewing and which row or cell they're on, with colored cell outlines.
- Row order uses a fractional sort key, so inserts never renumber.

### 6.8 Documents and rich text (Yjs, Java relay)

- **Editor**: TipTap (ProseMirror-based), open-source extensions only. It supports headings, lists, tables, code blocks, images pasted or uploaded (stored on the server), and markdown shortcuts while typing. Markdown import and export.
- **Item mentions**: typing `#` searches items. Inserting one creates a live chip (ID, name, status) and a link in the data model.
- **User mentions**: `@` notifies the person.
- **Co-editing**: Yjs runs in the browser. The Java server speaks the y-websocket sync and awareness protocol. It relays updates, appends them to storage, and tracks presence (cursors with names).
- The server does not merge Yjs data (no Node, no native library). Instead:
  - **Compaction**: clients periodically upload a compacted full state. The server keeps earlier snapshots as version history, so a bad compaction is recoverable.
  - **Readable copy**: on save or idle, the client uploads a readable projection (ProseMirror JSON + markdown). The server uses it for search, export, link extraction and history diffs.
- **The builder must load-test** relay and storage growth. That includes 50 people in one document, and the case where Yjs updates pile up between compactions.
- Rich-text **fields** on table items (for example a BA requirement's description) use the same editor but don't need co-typing. They use the table edit path with a whole-value write.

### 6.9 Comments

- Anchors can be an item, a single cell (item + field), or a text range in a document. Document anchors use Yjs relative positions, so they survive edits.
- Threads support replies, @mentions, resolve and reopen. Unresolved counts show on rows, cells and documents.
- A comment panel per list or document shows open, resolved and mentions of me.

### 6.10 Notifications

In-app only. There's a bell with a list and live push over the same WebSocket. Triggers: @mention, a reply in your thread, a change to an item you own or are linked to, a 확인요청 sent to you, and an 영향확인 flag on your item.

### 6.11 Search

Global search by ID, name and text across items, documents and comments. Korean substring search uses PostgreSQL trigram indexes.

### 6.12 Excel import and export

- **Import**: upload an xlsx, pick the sheet, map columns to template fields (the mapping is saved per template), preview with validation errors, then commit. It can match on ID to update existing rows instead of adding duplicates.
- **Export**: any list, filtered view or the 추적표 to xlsx using the project's template column layout. Documents export to markdown (and xlsx/HTML where useful).
- The 화면 reference in the WINGS 화면조사 (전체화면목록.xlsx, 화면설명.xlsx with I=화면ID, M=화면내용, N=주요기능, O–U=기능 구분) is the first import format to support.

### 6.13 Users, permissions, security

- Local accounts. Admins create accounts individually or by bulk xlsx import, and reset passwords. LDAP comes later.
- Default permissions: everyone reads everything. 현업 edit their own 현업 requirements. BAs and 설계/개발 edit items in their assigned 업무. Admins manage users, 업무 and templates. Roles and 업무 assignment are per user.
- Security for 보안성 검토:
  - password hashing (Argon2 or bcrypt)
  - a configurable password policy, failed-login lockout and session timeout
  - an audit log of logins and data changes
  - configurable TLS using the company's certificate

### 6.14 Performance targets

These are my calls, and the builder verifies them with load tests:

- 500 concurrent users with open WebSocket connections on one server process.
- Opening a list of 20,000 rows: first screen in under 1s. Sort or filter: under 200ms.
- A cell edit shows up for other viewers in under 300ms on the LAN.
- Opening a document: under 500ms. Co-typing latency: under 150ms on the LAN.
- 추적표 with gaps for the whole project: under 2s.

### 6.15 Stack and deployment

- **Server**: Java 21 (or newer LTS), Spring Boot with virtual threads, WebSockets. Flyway runs database migrations automatically at startup.
- **Database**: PostgreSQL, using JSON columns for template fields and pg_trgm for Korean search. It's installed once on the server from its own offline installer.
- **Browser**: React + TypeScript, TipTap + Yjs, a virtualized grid component and a diagram library for ERDs. Everything is bundled into the server, with fonts included and no CDN.
- **Bundle**: the app JAR plus a bundled Java runtime, with a single start script and one config file (DB connection, port, TLS). Each file stays under 150MB, split into parts if needed. Bundles are built for Windows x64 and Linux x64, since the server OS isn't fixed. **My call:** the runtime is the full Eclipse Temurin 25 JRE rather than a jlink-trimmed one. Its size is still well under the limit, and a module that jlink left out would only show up as a crash inside the airgap.
- **Upgrades**: replace the bundle and restart. Migrations run themselves.
- **Backups**: a scheduled `pg_dump` to a configured folder, plus a backup and restore guide.
- **Offline check**: the release build is tested with networking disabled.

### 6.16 Room for AI later (nothing built now)

- All requirement and 산출물 data sits behind a server-side Java service layer with a clear item and link API. A future Bedrock integration (Anthropic Java SDK, Bedrock backend) can read and propose changes through it, with no changes to how data is stored.
- AI suggestions should later be able to arrive as ordinary proposed edits or comments. That's why comments and history are first-class.

### 6.17 Room for a desktop app later (Tauri; nothing built now)

The user wants the platform to end up as a Tauri desktop app tuned for desktop use (user, 2026-11-24). It is not built in phases 1–4, but these rules apply from the first line of frontend code:

- **The Tauri shell will load the server URL** rather than bundling its own copy of the UI. With 500 PCs inside an airgap, UI updates then ship with the server and never need a reinstall. Cookies, the WebSocket and the API stay same-origin, and the client can never run a different version from the server. My call.
- The frontend never relies on browser chrome. Navigation, back, close and new-window all have in-app equivalents, and routes stay URL-based so the same build runs in Edge and in the Tauri window.
- Anything that differs between the browser and the desktop (saving a file, OS notifications, opening a window, the clipboard) goes through one `platform` module with a browser implementation. The Tauri implementation is added later with no other code changing.
- Keyboard shortcuts live in one keymap, so the desktop build can claim keys a browser keeps for itself (Ctrl+W, Ctrl+N, Ctrl+T).
- The WebSocket hello carries the client build id, and the server tells an out-of-date client to reload.
- Tauri's Rust core stays a thin shell with no business logic, so the "backend in Java" rule holds. The desktop exe will still need its own 보안성 검토, and Windows PCs need the WebView2 Runtime (built into Windows 11; Windows 10 must be checked).

### 6.18 Attachments

- Any item and any comment can carry files of any type. Files can be added by picking, dragging and dropping, or pasting (a screenshot pasted on a row or into a comment becomes an image attachment).
- Images show as thumbnails and open full size. PDFs open in the browser's viewer. Other files download. Office files get no preview in phase 1.
- Files are stored on the server's disk under a configured folder, named by their SHA-256 hash (the same file uploaded twice is stored once), with name, size, type, uploader and time in the database. The backup (§6.15) includes the folder.
- Adding or removing an attachment is recorded in the item's history. A removed file stays on disk until no item, comment or history entry refers to it.
- Limits: a configurable maximum file size (default 200MB, the same ceiling as the airgap import limit plus headroom). Files are always served with their stored content type and `nosniff`, and anything other than an image or PDF is served as a download.
- Rich-text fields and documents (phase 2–3) store pasted images as attachments too.

## 7. Build order

The platform is several projects in one. Each phase below ships something usable.

1. **Foundation and lists (현행 문서화)**: accounts, roles, 업무, 현행 시스템, project, the template engine with 업무 overrides and required fields, items with 구분, child rows, links (including 사용·매핑) and 연결 보기, history, attachments, the grid with live cell sync and presence, comments on rows and cells, Excel import (with the WINGS presets) and export, search, and the deployable bundle.
2. **Requirement flow and traceability (개선)**: 현업/BA levels and statuses, rich-text requirement bodies with pasted images (TipTap without co-typing), 확인요청 and 확인완료, 영향확인 flags, notifications, the generated 추적표 with the gap view, and the named 현행 baseline.
3. **Documents**: TipTap + Yjs co-editing, item and user mentions, comments on text ranges, 프로세스명세서, 화면설계서 with screen images and an embedded IO view, and markdown import and export.
4. **Diagrams**: 논리 ERD and 물리 ERD as views over the lists.
5. **Later**: LDAP, more baselines (per 단계), an importer that reads current schemas and source, AI (§6.16), and the Tauri desktop app (§6.17).

## 8. Left to the builder

- The choice of grid component and diagram library (open-source license, offline-bundleable, virtualized at the scale in §6.14).
- API and wire formats, database schema details, and indexing.
- How the Java server implements the y-websocket protocol without server-side merging, within the §6.8 constraints. If a pure-Java Yjs merge implementation proves reliable, it can replace client-side compaction.
- The testing strategy, including load tests for §6.14 and an offline run of the release build.
- Project and code layout.

## 9. Calls I made (please check)

- Approach A, as described in §5.
- PostgreSQL instead of a built-in database, for JSON template fields and Korean search at this scale.
- Edge 120 and later as the browser target until the airgap version is known.
- Bundles for both Windows and Linux.
- Statuses and the 영향확인 behavior in §6.3.
- One list per 산출물 type with 구분 (현행/신규, 변경 computed) instead of separate AS-IS and TO-BE lists (§6.4).
- 사용·매핑 links between 화면, 프로그램, 테이블, 인터페이스 and 엔터티 (§6.2).
- The named 현행 baseline moved up to phase 2.
- The Tauri shell loads the server URL (§6.17).
- The physical 테이블/컬럼 list as the source of the 물리 ERD.
- The default permissions in §6.13.
- The performance targets in §6.14.
- In-app notifications only.
