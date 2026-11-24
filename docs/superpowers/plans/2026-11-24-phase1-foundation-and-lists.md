# req Phase 1 — 현행 문서화 기반 (Foundation and Lists) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The first usable `req`. It covers accounts, 업무 and 현행 시스템, per-업무 templates, and live Excel-like lists for every 산출물 type with 구분. It also has links with 연결 보기, history, comments, attachments, Excel import (with the WINGS presets) and export, search, and an offline bundle for Linux and Windows.

**Architecture:**
- One Spring Boot process (Java 25, virtual threads) runs over PostgreSQL 16. It serves the React SPA and a raw-WebSocket sync hub.
- Lists are server-authoritative. The browser loads a whole list once and sends edits up as batches over the WebSocket. The server validates each cell, writes under row locks, records history and broadcasts full item snapshots to every subscriber of that list.
- All data access goes through Java services (`ItemService`, `LinkService`, …). Phase 2, the later AI work (§6.16) and the later Tauri shell (§6.17) all build on them.

**Tech Stack:**
- **Server:** Java 25 (Temurin), Gradle 9.6.1 (Kotlin DSL), Spring Boot 4.2.0 (Spring Framework 7, Spring Security 7, Jackson 3), Spring JDBC `JdbcClient`, Flyway, PostgreSQL 16 with pg_trgm, fastexcel 0.20.3 and fastexcel-reader 0.20.3.
- **Server tests:** JUnit 5, AssertJ, Testcontainers.
- **Frontend:** React 19.3.1, TypeScript 6.0.3, Vite 8.3.8, react-router 8.5.2, @tanstack/react-virtual 3.14.28.
- **Frontend tests:** Vitest 5.1.1, jsdom 31.0.1, @testing-library/react 16.3.3, @playwright/test 1.65.1.

**Spec:** `docs/superpowers/specs/2026-11-24-requirements-platform-design.md`. This plan is phase 1 of §7. Read §6.1–6.2, §6.4–6.7, §6.9, §6.11–6.15, §6.17 and §6.18 before any task.

## Global Constraints

**Server**
- Server code is Java only. No Python or JavaScript runs on the server at runtime, and there are no native libraries (spec §4).
- Use the Java 25 toolchain (`org.gradle.toolchains.foojay-resolver-convention` 1.0.0) and package root `req`. Gradle group is `req`, version `0.1.0`.
- Spring Boot 4.2.0 starters: `spring-boot-starter-webmvc`, `-websocket`, `-security`, `-jdbc`, `-flyway`, `-actuator`, `-validation`. Also `org.flywaydb:flyway-database-postgresql` and `org.postgresql:postgresql`.
- Jackson is version 3 (`tools.jackson.*` packages). Don't import `com.fasterxml.jackson.databind`.
- No JPA or Hibernate. Use plain SQL through `JdbcClient`.
- `spring.threads.virtual.enabled: true`.
- WebSockets are raw `TextWebSocketHandler` with the JSON protocol in Task 7. No STOMP or SockJS.

**Database**
- `sort_key` columns are `text collate "C"`.
- Timestamps are `timestamptz`. The server stores UTC, and the UI shows `yyyy-MM-dd HH:mm` in Asia/Seoul.
- The database must use a UTF-8 locale in which Hangul counts as letters. The server refuses to start otherwise (Task 1).

**Frontend**
- Pin every npm dependency to the exact versions above (`save-exact=true` in `web/.npmrc`).
- No runtime requests to anything but the app's own origin: no CDN, no web fonts, no telemetry.
- Fonts are system stacks only:
  - UI: `'Malgun Gothic','Apple SD Gothic Neo',system-ui,sans-serif`
  - Code: `Consolas,'D2Coding',ui-monospace,monospace`
- Target Edge 120+ (Vite `build.target: ['edge120']`).
- All UI copy is Korean. Tauri readiness (spec §6.17):
  - Only `web/src/platform/` may trigger downloads, notifications, `window.open` or clipboard writes.
  - Every shortcut is declared in `web/src/keymap.ts`.
  - No feature depends on the browser back button.
  - The WebSocket `hello` message carries the build id.

**Security defaults** (config keys in brackets)
- bcrypt strength 12.
- Lockout after 5 failed logins for 15 minutes (`req.security.lockout.max-failures: 5`, `req.security.lockout.minutes: 15`).
- Session timeout `30m` (`server.servlet.session.timeout`).
- Passwords: minimum 10 characters, containing both letters and digits, and not equal to the login (`req.security.password.min-length: 10`).
- Attachment maximum size is 200MB (`req.attachments.max-size: 200MB`).

**Performance targets** (spec §6.14, verified in Task 18)
- 500 concurrent WebSocket users on one process.
- A 20,000-row list shows its first screen in under 1s, and sorts or filters in under 200ms.
- A cell edit reaches other viewers in under 300ms on the LAN.

**Bundle:** every file carried into the airgap must be under 150MB (157,286,400 bytes).

**Git**
- Never `git add -A`. Stage only the files the task names.
- `reference_project/`, `reference_text/` and `Software_Requirements_3rd_Edition.pdf` never get committed.
- Commit messages follow Conventional Commits and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Decisions this plan makes (spec §8 left them to the builder)

**Server**
- `JdbcClient` and plain SQL, not JPA, for predictable SQL and JSONB handling.
- Edits are last-write-wins per cell. The spec's "version it was based on" is dropped: per-field writes under a row lock already keep concurrent edits to different cells, and history keeps any overwritten value.
- Cells that fail validation in a batch are rejected one by one and the rest still applies, because a paste of 300 cells shouldn't fail over one bad date.
- On import, a blank cell means "no change", never "clear".
- 연결 보기 walks upstream along reverse edges and downstream along forward edges only. It never crosses to siblings, because a shared 프로그램 would otherwise pull in the whole project. `ERD_REL` is lateral and is only shown at depth 1.
- The server exposes `GET /api/meta` (item types, link types, roles, field types) as the single source of truth. The frontend never hard-codes those lists.

**Frontend**
- The client loads the whole list of a type and filters, sorts and groups locally. 20k rows are about 1MB gzipped.
- The grid is our own, on `@tanstack/react-virtual`, with a single hidden `<textarea>` as the keyboard sink. Canvas grids lose the first syllable of Korean IME input, and the demo proved this approach.
- Undo skips cells that someone else has changed since, and says so.

**Libraries and bundle**
- fastexcel instead of Apache POI, because it is small and streams.
- bcrypt instead of Argon2, so no BouncyCastle dependency.
- The bundle ships the full Temurin 25 JRE (spec §6.15, my call).

## Review Focus

1. **Korean input and search.**
   - An edit started by IME composition keeps its first syllable: typing `가나` into an idle cell stores `가나`. Task 8 has a Playwright CDP test.
   - Two-syllable searches like `화면` find substrings. Task 16 tests this.
2. **Excel clipboard and formats.**
   - Quoted cells containing newlines or tabs, `""` escapes, a trailing newline, and a single copied cell filling a larger selection. Task 9 tests these.
   - `1,234` stays a number, and `2026. 11. 24.` and Excel serial 46350 become the date 2026-11-24. Task 4 tests these.
3. **Two people editing different cells of the same row at the same moment.** Both edits survive. Task 5 runs a concurrent test.
4. **Network trouble.**
   - A dropped connection resends pending batches with the same op id, and they apply exactly once. Tasks 7 and 8 test this.
   - A stalled client is cut off without delaying anyone else's broadcast. Task 7 tests this.
5. **Korean file names in downloads** (attachments and exports) arrive intact. The server sends `Content-Disposition` with `filename*=UTF-8''…`. Tasks 13 and 14 test this.

## File map

```
settings.gradle.kts, build.gradle.kts (root: bundle tasks), gradle.properties (JRE URLs + sha256), gradle/libs.versions.toml
server/build.gradle.kts
server/src/main/java/req/
  ReqApplication.java
  common/        ApiException, ApiErrorHandler, Json (JsonMapper bean), ClockConfig
  config/        SecurityConfig, WebConfig (SPA fallback, compression), StartupChecks
  auth/          Role, UserPrincipal, UserDirectory, UserPrincipalArgumentResolver, PasswordPolicy,
                 LoginAttempts, AuditLog, UserService, UserImport, AuthController, AdminUserController, BootstrapAdmin
  project/       ProjectService, ProjectCreatedEvent, Permissions, ProjectController, AdminProjectController, BootstrapProject
  meta/          ItemType, FieldType, LinkType, MetaController
  template/      FieldDef, ResolvedTemplate, DefaultTemplates, TemplateService, FieldCoercer, FieldValueException,
                 CoercionContext, TemplateController, AdminTemplateController, TemplateChangedEvent
  item/          ItemDto, FieldEdit, NewItem, Move, Batch, Rejection, BatchResult, ListPayload, ItemService,
                 ItemRepository, CodeGenerator, SortKeys, SearchText, HistoryEntry, HistoryService, ItemsChangedEvent, ItemController
  link/          LinkView, ItemRef, LinkService, LinksChangedEvent, TraceService, Trace, TraceNode, OriginLabel, LinkController
  sync/          SyncHandler, HandshakeAuth, ListHub, ListKey, OpDedup, PresenceTracker, SyncMessages, SyncConfig
  view/          SavedViewService, SavedViewController
  comment/       CommentService, ThreadView, CommentView, Mentions, CommentController, CommentsChangedEvent
  attachment/    BlobStore, AttachmentService, AttachmentView, ContentTypes, ContentDisposition, AttachmentController, BlobGc
  excel/         XlsxExporter, ExportSpec, ExportController, ImportService, ImportSession, ImportRequest,
                 ImportPreview, ImportPresets, CellText, ImportController
  search/        SearchService, SearchResult, SearchController
  dev/           DevSeed (profiles dev,e2e)
server/src/main/resources/application.yml, application-dev.yml, application-e2e.yml, db/migration/V1__…V10__
server/src/test/java/req/support/  TestcontainersConfig, TestReqApplication, IntegrationTest (login + api helpers)
server/src/test/java/req/<package>/…Test.java   (mirrors main)
web/  package.json, .npmrc, vite.config.ts, tsconfig.json, index.html, playwright.config.ts
web/src/  main.tsx, App.tsx, styles/tokens.css, keymap.ts, meta.ts
  api/       http.ts, types.ts
  platform/  index.ts, browser.ts
  sync/      SyncSocket.ts, ListStore.ts
  grid/      Grid.tsx, CellEditor.tsx, cells.tsx, columns.ts, selection.ts, tsv.ts, pastePlan.ts, undo.ts, viewModel.ts
  panels/    DetailPanel.tsx, InfoTab.tsx, ChildrenTab.tsx, LinksTab.tsx, TraceTree.tsx, HistoryTab.tsx, CommentsTab.tsx, AttachmentsTab.tsx
  pages/     LoginPage, PasswordPage, AppShell, ListPage, ItemPage, TracePage, ImportPage,
             admin/UsersPage, admin/ProjectPage, admin/TemplatesPage
web/e2e/  support.ts, *.spec.ts
loadtest/ build.gradle.kts, src/main/java/req/loadtest/LoadTest.java
dist/     bin/req.sh, bin/req.cmd, bin/backup.sh, bin/backup.cmd, config/application.yml, docs/INSTALL.md
scripts/  smoke-linux-bundle.sh
docs/DEVELOPMENT.md, docs/perf/phase1.md
```

## Shared conventions (every task)

- **API errors.** Status codes plus a JSON body `{"code":"…","message":"<Korean>"}`, thrown as `new ApiException(HttpStatus, code, message)` and rendered by `ApiErrorHandler`. Codes used in this plan:
  - `BAD_CREDENTIALS`, `LOCKED`, `PASSWORD_POLICY`, `PASSWORD_CHANGE_REQUIRED`
  - `FORBIDDEN`, `NOT_FOUND`, `DUPLICATE_CODE`, `INVALID_*`, `UNKNOWN_*`
  - `LINK_TYPE_MISMATCH`, `CARDINALITY`, `FIELD_IN_USE`, `FILE_TOO_LARGE`, `BATCH_TOO_LARGE`
- **Item field addresses** (in edits, history, comments and import mappings):
  - core fields: `code`, `name`, `biz`, `system`, `origin`, `owner`, `status`
  - template fields: `fields.<key>`
  - history only: `attachments`, `link.<LINK_TYPE>`
- **Time.** Inject `java.time.Clock` and never call `Instant.now()` directly. Tests swap in `req.support.MutableClock`.
- **Integration tests** extend `req.support.IntegrationTest`.
  - It uses a singleton Testcontainers `postgres:16` with `@ServiceConnection`.
  - Helpers: `admin()`, `user(Role, String... bizCodes)` (creates a user with password change already done and returns a logged-in `TestSession`), `TestSession.get/post/patch/delete(path, body)` returning `TestResponse(status, json)`, `TestSession.ws()`.
  - Tests never assume empty tables. They create their own data with unique codes (`"T" + UUID`).
- **E2E.**
  - `web/playwright.config.ts` starts the server through `webServer: { command: 'cd .. && ./gradlew :server:bootTestRun --args=--spring.profiles.active=e2e', url: 'http://127.0.0.1:18080/actuator/health', reuseExistingServer: true, timeout: 180000 }`.
  - The `e2e` profile listens on 18080 and serves `file:../web/dist/`.
  - `DevSeed` creates:
    - 업무 회계(AC), 자금(FM), 증거금(MG)
    - users `admin`, `ba1` (증거금), `ba2` (회계), `dev1` (증거금), `biz1`, `viewer1`, all with password `Passw0rd!e2e` and password change done
    - a 현행 시스템 `WINGS+`
  - `web/e2e/support.ts` has `loginAs(page, login)` and `apiAs(login)`.
- **Commands.**
  - `./gradlew :server:test` runs the server tests.
  - `cd web && npm test` runs Vitest.
  - `cd web && npx playwright test` runs E2E. Run `npm run build` first.
  - Podman needs the Testcontainers environment variables from `docs/DEVELOPMENT.md`.

---

### Task 1: Build skeleton, database check, SPA shell, platform and keymap modules

**Files:**
- Create:
  - root: `settings.gradle.kts`, `build.gradle.kts`, `gradle/libs.versions.toml`, the Gradle wrapper (`gradle wrapper --gradle-version 9.6.1`)
  - `server/build.gradle.kts`, `server/src/main/java/req/ReqApplication.java`
  - `req/common/{Json,ClockConfig}.java`, `req/config/{StartupChecks,WebConfig}.java`
  - `application.yml`, `application-dev.yml`, `application-e2e.yml`, `db/migration/V1__extensions.sql`
  - test support: `req/support/{TestcontainersConfig,TestReqApplication,MutableClock}.java`
  - web: `web/` (Vite React TS app, `.npmrc`, `vite.config.ts`, `index.html`, `src/main.tsx`, `src/App.tsx`, `src/styles/tokens.css`, `src/platform/{index,browser}.ts`, `src/keymap.ts`)
  - docs: `docs/DEVELOPMENT.md`
- Modify: `.gitignore` (add `/reference_project/`, `/reference_text/`, `/Software_Requirements_3rd_Edition.pdf`, `web/node_modules/`, `web/dist/`, `build/`, `.gradle/`, `server/data/`, `.playwright-mcp/`)
- Test: `server/src/test/java/req/config/{StartupChecksTest,SpaFallbackTest}.java`, `web/src/keymap.test.ts`, `web/src/platform/browser.test.ts`

**Interfaces:**
- Produces:
  - **`StartupChecks.verifyHangulTrigrams(JdbcClient db)`.** It throws `IllegalStateException` whose message contains `LC_CTYPE` when `show_trgm('증거금')` returns an empty array. An `ApplicationRunner` calls it at startup.
  - **SPA fallback.** A GET for a path that doesn't start with `/api`, `/ws` or `/actuator`, and has no `.` in its last segment, forwards to `/index.html`.
  - **Build id.**
    - Gradle computes `buildId` (`-PbuildId=…`, or else `"${version}-${epochMillis}"`), writes it into `build-info.properties` as `build.id`, and passes it as `VITE_BUILD_ID` to `npm run build`.
    - The server reads it through `BuildProperties` and uses `"dev"` when that's absent. The web side reads `import.meta.env.VITE_BUILD_ID ?? 'dev'`.
  - **`web/src/platform/index.ts`.**
    ```ts
    export interface Platform { isDesktop: boolean; saveFile(name: string, data: Blob): Promise<void>;
      notify(title: string, body: string): void; openWindow(path: string): void; writeClipboardText(text: string): Promise<void>; }
    export const platform: Platform
    ```
    Only the browser implementation exists in this phase.
  - **`web/src/keymap.ts`.**
    - `export const keymap: Record<KeyAction, string | string[]>`. Its actions:
      - `undo: 'Mod+Z'`, `redo: ['Mod+Y','Mod+Shift+Z']`, `fillDown: 'Mod+D'`
      - `copy: 'Mod+C'`, `paste: 'Mod+V'`, `selectAll: 'Mod+A'`
      - `openDetail: 'Mod+Enter'`, `openDetailWindow: 'Mod+Shift+Enter'`
      - `insertRow: 'Mod+Shift+='`, `deleteRow: 'Mod+-'` (Excel's insert and delete row)
      - `search: 'Mod+K'`, `comment: 'Shift+F2'`, `editCell: ['Enter','F2']`
    - `export function matches(e: KeyboardEvent, binding: string | string[]): boolean`. `Mod` means Ctrl on Windows and Linux and Meta on macOS.
  - **Builds.**
    - `bootJar` depends on `:server:webBuild` (an `Exec` task running `npm ci` when the lockfile changed, then `npm run build`) and packs `web/dist` into `BOOT-INF/classes/static`.
    - The `dev` and `e2e` profiles serve `file:../web/dist/` instead.
    - Vite's dev server proxies `/api` and `/ws` (with `ws: true`) to `http://localhost:8080`.

- [ ] **Step 1: Write the failing tests**

```java
// StartupChecksTest (extends IntegrationTest-less @SpringBootTest + TestcontainersConfig)
@Test void hangulTrigramsPresentOnDefaultDatabase() {
  assertThatCode(() -> StartupChecks.verifyHangulTrigrams(db)).doesNotThrowAnyException();
  assertThat(db.sql("select array_length(show_trgm('증거금'),1)").query(Integer.class).single()).isGreaterThan(0);
}
@Test void cLocaleDatabaseIsRejected() {
  db.sql("create database c_locale_check template template0 encoding 'UTF8' lc_ctype 'C' lc_collate 'C'").update();
  JdbcClient c = JdbcClient.create(dataSourceFor("c_locale_check")); // helper: same container, other db
  c.sql("create extension if not exists pg_trgm").update();
  assertThatThrownBy(() -> StartupChecks.verifyHangulTrigrams(c)).isInstanceOf(IllegalStateException.class).hasMessageContaining("LC_CTYPE");
}
@Test void flywayInstalledPgTrgm() {
  assertThat(db.sql("select count(*) from pg_extension where extname='pg_trgm'").query(Integer.class).single()).isEqualTo(1);
}
// SpaFallbackTest (RANDOM_PORT; put a stub static/index.html in src/test/resources/static)
@Test void spaRouteServesIndex() { /* GET /lists/SCREEN → 200, text/html, body contains "<div id=\"root\">" */ }
@Test void unknownApiIsNotSpa() { /* GET /api/nope → status != 200 and content-type not text/html */ }
```

```ts
// keymap.test.ts
it('Mod+D matches ctrl on windows', () => { setPlatform('Win32'); expect(matches(kd({key:'d', ctrlKey:true}), keymap.fillDown)).toBe(true); expect(matches(kd({key:'d', metaKey:true}), keymap.fillDown)).toBe(false); });
it('Mod+D matches meta on mac', () => { setPlatform('MacIntel'); expect(matches(kd({key:'d', metaKey:true}), keymap.fillDown)).toBe(true); });
it('redo accepts either binding', () => { setPlatform('Win32'); expect(matches(kd({key:'y', ctrlKey:true}), keymap.redo)).toBe(true); expect(matches(kd({key:'Z', ctrlKey:true, shiftKey:true}), keymap.redo)).toBe(true); });
it('Shift+F2 does not match F2 alone', () => { expect(matches(kd({key:'F2'}), keymap.comment)).toBe(false); });
// platform/browser.test.ts
it('saveFile clicks a temporary download anchor with the file name', async () => { /* spy on HTMLAnchorElement.prototype.click; await browserPlatform.saveFile('화면목록.xlsx', new Blob(['x'])); expect anchor.download === '화면목록.xlsx' and anchor removed afterwards */ });
```

- [ ] **Step 2: Run to verify they fail.** Run `./gradlew :server:test --tests 'req.config.*'` and `cd web && npm test`. Expected: compilation or import failures.
- [ ] **Step 3: Implement.**
  - Write the Gradle build.
  - Write `V1__extensions.sql` containing `create extension if not exists pg_trgm;`.
  - Write `StartupChecks`. It also logs the database's `lc_ctype`.
  - Write `WebConfig`: the SPA forward, plus `server.compression.enabled: true` with `mime-types: application/json,text/html,text/css,application/javascript` and `min-response-size: 2KB`.
  - Write the web app: a Vite React TS app whose `App.tsx` renders `<div>req</div>` behind a router, the keymap, the browser platform, and `tokens.css` with the color tokens taken from the demo's light theme.
  - Write `docs/DEVELOPMENT.md`. It covers the podman environment (`export DOCKER_HOST="unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}')"`, `export TESTCONTAINERS_RYUK_DISABLED=true`) and the commands in Shared conventions.
- [ ] **Step 4: Run tests to verify they pass.** Same commands. Expected: PASS. Then run `./gradlew :server:bootJar` and check that `server/build/libs/server-0.1.0.jar` contains `BOOT-INF/classes/static/index.html`: `unzip -l … | grep static/index.html` prints one line.
- [ ] **Step 5: Commit.** `git add` the files above, then `git commit -m "build: gradle + spring boot + vite skeleton with hangul trigram check"`.

---

### Task 2: Accounts, login, lockout, audit, user admin

**Files:**
- Create:
  - `server/src/main/resources/db/migration/V2__users.sql`
  - `req/common/{ApiException,ApiErrorHandler}.java`
  - `req/config/SecurityConfig.java`
  - `req/auth/*` (see File map), `req/support/IntegrationTest.java`
  - web: `web/src/api/{http,types}.ts`, `web/src/pages/{LoginPage,PasswordPage,AppShell}.tsx`, `web/src/pages/admin/UsersPage.tsx`
  - e2e: `web/playwright.config.ts`, `web/e2e/support.ts` (`loginAs`, and `apiAs(login)` with `createUser`)
  - `req/dev/DevSeed.java`: the users from Shared conventions. Task 3 adds 업무, 현행 시스템 and assignments.
- Test: `req/auth/{AuthFlowTest,PasswordPolicyTest,UserImportTest}.java`, `web/e2e/login.spec.ts`

```sql
-- V2__users.sql
create table app_user (
  id bigint generated always as identity primary key,
  login text not null unique,
  display_name text not null,
  department text not null default '',
  password_hash text not null,
  role text not null check (role in ('ADMIN','BA','DEV','BUSINESS','VIEWER')),
  active boolean not null default true,
  must_change_password boolean not null default true,
  failed_logins int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now());
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id bigint references app_user, login text, action text not null, detail jsonb not null default '{}', ip text);
```

**Interfaces:**
- Produces:
  - **`Role`** has `ADMIN, BA, DEV, BUSINESS, VIEWER`, each with `String label()`: 관리자, BA, 설계/개발, 현업, 조회.
  - **`record UserPrincipal(long id, String login, String displayName, Role role, Set<Long> bizIds, boolean mustChangePassword)`.** `bizIds` stays empty until Task 3.
  - **`UserDirectory`.** `UserPrincipal principal(long userId)` caches results in a `ConcurrentHashMap`. `void invalidate(long userId)`.
  - **`UserPrincipalArgumentResolver`.** Controller methods take a `UserPrincipal` parameter.
  - **`AuditLog.record(Long userId, String login, String action, Map<String,Object> detail, String ip)`.** Actions: `LOGIN_OK`, `LOGIN_FAIL`, `LOGIN_LOCKED`, `LOGOUT`, `PASSWORD_CHANGE`, `USER_CREATE`, `USER_UPDATE`, `PASSWORD_RESET`, `USER_IMPORT`.
  - **Auth REST.**
    - `POST /api/auth/login {login,password}` returns 200 `{user}`, 401 `BAD_CREDENTIALS`, or 423 `LOCKED` with `{until}`.
    - `POST /api/auth/logout` and `GET /api/auth/me`.
    - `POST /api/auth/password {current,next}`.
  - **Admin REST.**
    - `GET/POST /api/admin/users` and `PATCH /api/admin/users/{id}` (role, displayName, department, active).
    - `POST /api/admin/users/{id}/reset-password` returns `{tempPassword}`.
    - `POST /api/admin/users/import` (xlsx with columns 아이디, 이름, 부서, 역할) returns an xlsx with columns 아이디, 이름, 임시 비밀번호, 결과.
  - **Security and session.**
    - CSRF uses `csrf.spa()`. The client sends `X-XSRF-TOKEN` from the `XSRF-TOKEN` cookie.
    - An unauthenticated `/api/**` request gets a JSON 401 and never a redirect.
    - While `mustChangePassword` is set, every `/api/**` request except `me`, `password` and `logout` returns 403 `PASSWORD_CHANGE_REQUIRED`.
  - **`BootstrapAdmin`.** When `app_user` is empty, it creates `admin` (ADMIN) with `req.bootstrap.admin-password` if that's set. Otherwise it uses a random 16-character password and logs it once at WARN.
  - **Web.**
    - `api.get/post/patch/del/upload` throw `ApiError{status, code, message}`.
    - A 401 navigates to `/login`. `PASSWORD_CHANGE_REQUIRED` navigates to `/password`.

- [ ] **Step 1: Write the failing tests**

```java
// AuthFlowTest extends IntegrationTest
@Test void loginThenMe() { var s = loginFresh("u1", Role.BA); assertThat(s.get("/api/auth/me").json().path("login").asString()).isEqualTo("u1"); }
@Test void fiveWrongPasswordsLockForFifteenMinutes() {
  createUser("u2"); for (int i=0;i<5;i++) assertThat(anon().post("/api/auth/login", Map.of("login","u2","password","wrong")).status()).isEqualTo(401);
  var r = anon().post("/api/auth/login", Map.of("login","u2","password",PW)); assertThat(r.status()).isEqualTo(423); assertThat(r.json().path("code").asString()).isEqualTo("LOCKED");
  clock.advance(Duration.ofMinutes(15).plusSeconds(1)); assertThat(anon().post("/api/auth/login", Map.of("login","u2","password",PW)).status()).isEqualTo(200);
}
@Test void mustChangePasswordBlocksOtherApis() { /* admin creates a second ADMIN user → that user logs in with the temp password → GET /api/admin/users → 403 PASSWORD_CHANGE_REQUIRED; POST /api/auth/password → 200; GET /api/admin/users → 200 */ }
@Test void postWithoutCsrfIs403() { /* raw POST /api/auth/logout with session cookie but no X-XSRF-TOKEN → 403 */ }
@Test void unauthenticatedApiIsJson401() { /* GET /api/auth/me without cookie → 401, content-type application/json */ }
@Test void auditRecordsOkAndFail() { /* after one fail + one ok for u3: audit_log has LOGIN_FAIL then LOGIN_OK rows for login 'u3' */ }
@Test void sessionTimeoutIs30Minutes() { assertThat(env.getProperty("server.servlet.session.timeout")).isEqualTo("30m"); }
@Test void bootstrapCreatedAdmin() { /* app_user has login 'admin' with role ADMIN (test profile sets req.bootstrap.admin-password) */ }
// PasswordPolicyTest (unit)
@ParameterizedTest @CsvSource({"abc12345,PASSWORD_POLICY","abcdefghij,PASSWORD_POLICY","1234567890,PASSWORD_POLICY","kim0000001,ok"}) void policy(String pw, String expected) { /* login "kim0000001" → equal-to-login rejected */ }
// UserImportTest
@Test void importCreatesUsersAndReportsDuplicates() { /* xlsx rows (ba9,김민준,증거금운영팀,BA) and (admin,중복,,관리자) → response xlsx row1 결과 "생성", 임시 비밀번호 length 12; row2 결과 "이미 있음" */ }
```

```ts
// web/e2e/login.spec.ts
test('new user must change password then lands in the app', async ({ page }) => {
  const tmp = await (await apiAs('admin')).createUser({ login: `e2e${Date.now()}`, role: 'BA' }); // returns tempPassword
  await page.goto('/'); await page.getByLabel('아이디').fill(tmp.login); await page.getByLabel('비밀번호').fill(tmp.tempPassword); await page.getByRole('button', { name: '로그인' }).click();
  await expect(page).toHaveURL(/\/password$/); /* fill 현재/새 비밀번호, 확인 */ await expect(page.getByText('신원장')).toBeVisible();
});
```

- [ ] **Step 2: Run to verify they fail.** `./gradlew :server:test --tests 'req.auth.*'`. Expected: FAIL.
- [ ] **Step 3: Implement** the auth package, `SecurityConfig`, `ApiErrorHandler`, `IntegrationTest` and the web pages.
  - Temp passwords are 12 characters from `[A-HJ-NP-Za-km-z2-9]`, with at least one letter and one digit.
  - The import reads the first sheet with fastexcel-reader. The header row is row 1, and columns are matched by header text.
  - The 역할 column accepts either the Korean labels or the enum names.
- [ ] **Step 4: Run tests to verify they pass.** Server tests, then `npm run build && npx playwright test login.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(auth): local accounts, lockout, audit log, user admin`.

---

### Task 3: Project, 업무, 현행 시스템, permissions

**Files:**
- Create: `db/migration/V3__project.sql`, `req/project/*`, `req/meta/{ItemType,FieldType,LinkType,MetaController}.java`, `web/src/meta.ts`, `web/src/pages/admin/ProjectPage.tsx`
- Modify:
  - `UserDirectory`: load `bizIds` from `user_biz`.
  - `DevSeed`: 업무 회계(AC), 자금(FM), 증거금(MG); 현행 시스템 `WINGS+`; the 업무 assignments from Shared conventions.
  - `AppShell.tsx`: top-bar 업무 filter (전체 + list), with the last choice kept in `localStorage['req.biz']`, wrapped in try/catch.
- Test: `req/project/{PermissionsTest,ProjectAdminTest}.java`

```sql
-- V3__project.sql
create table project (id bigint generated always as identity primary key, code text not null unique, name text not null, created_at timestamptz not null default now());
create table biz (id bigint generated always as identity primary key, project_id bigint not null references project, code text not null, name text not null,
  sort_key text collate "C" not null, active boolean not null default true, unique (project_id, code));
create table current_system (id bigint generated always as identity primary key, project_id bigint not null references project, name text not null,
  sort_key text collate "C" not null, unique (project_id, name));
create table user_biz (user_id bigint not null references app_user, biz_id bigint not null references biz, primary key (user_id, biz_id));
```

**Interfaces:**
- Produces:
  - **`ItemType`** enum with `label()`, `autoPrefix()`, `parent()` (nullable `ItemType`), `kind()` (`REQUIREMENT`, `DELIVERABLE` or `CHILD`) and `defaultStatuses()`. Its rows:

    | ItemType | label | autoPrefix | parent | defaultStatuses |
    |---|---|---|---|---|
    | GOAL | 원장 목표 | GOAL- | – | 진행중, 완료 |
    | BIZ_REQ | 현업 요구사항 | REQ-H- | – | 작성중, 제출, 분석중, 반영완료, 반려 |
    | BA_REQ | BA 요구사항 | REQ-B- | – | 작성중, 확인요청, 확인완료, 보완요청 |
    | ENTITY | 엔터티 | ENT- | – | 작성중, 검토중, 작성완료 |
    | ENTITY_ATTR | 속성 | ATTR- | ENTITY | (none) |
    | SCREEN | 화면 | TMP-SCR- | – | 작성중, 검토중, 작성완료 |
    | SCREEN_IO | 화면 IO 항목 | SIO- | SCREEN | (none) |
    | PROGRAM | 프로그램 | TMP-PGM- | – | 작성중, 검토중, 작성완료 |
    | PROGRAM_IO | 모듈 IO 항목 | PIO- | PROGRAM | (none) |
    | INTERFACE | 인터페이스 | IF- | – | 작성중, 검토중, 작성완료 |
    | TABLE | 테이블 | TMP-TBL- | – | 작성중, 검토중, 작성완료 |
    | TABLE_COLUMN | 컬럼 | COL- | TABLE | (none) |
    | UNIT_TEST | 단위테스트 케이스 | UT- | – | 작성중, 작성완료 |

  - **`FieldType`** has `TEXT, LONG_TEXT, NUMBER, DATE, SELECT, MULTI_SELECT, USER, BOOLEAN, ITEM_REF`.
  - **`LinkType`** is declared here with its rules, and Task 6 uses them. It carries `from`/`to` type sets, a forward and a reverse label, a `lateral` flag and a `maxIncomingPerTarget` value (`null` means unlimited):
    - `GOAL_REQ`: {GOAL} → {BIZ_REQ}. Labels 현업 요구사항 / 원장 목표. Max 1 incoming per target.
    - `REFINES`: {BIZ_REQ} → {BA_REQ}. Labels BA 요구사항 / 현업 요구사항.
    - `REQ_ITEM`: {BA_REQ} → every DELIVERABLE and CHILD type. Labels 반영 항목 / 관련 요구사항.
    - `USES`: {SCREEN, PROGRAM} → {PROGRAM, TABLE, INTERFACE}. SCREEN may target PROGRAM only. Labels 사용 / 사용처. Attribute `crud` holds a subset of "CRUD" and applies only to PROGRAM→TABLE.
    - `MAPS`: {ENTITY} → {TABLE}. Labels 물리 테이블 / 논리 엔터티.
    - `TESTS`: every DELIVERABLE type except UNIT_TEST → {UNIT_TEST}. Labels 단위테스트 / 테스트 대상.
    - `ERD_REL`: ENTITY→ENTITY or TABLE→TABLE, `lateral=true`. Labels 관계 / 관계. Attributes `cardinality` (`1:1`, `1:N` or `N:M`) and `label`.
  - **`GET /api/meta`** returns `{itemTypes:[…], linkTypes:[…], roles:[…], fieldTypes:[…], build:"<id>"}`.
  - **`ProjectService`.**
    - `long createProject(String code, String name, Long copyTemplatesFrom)` publishes `ProjectCreatedEvent(long projectId, Long copyTemplatesFrom)`.
    - `List<BizView> biz(long projectId)`, `List<SystemView> systems(long projectId)`, `void assignBiz(long userId, Set<Long> bizIds)` (which calls `UserDirectory.invalidate`).
  - **`BootstrapProject`.** When no project exists, it creates one from `req.bootstrap.project.code: SWJ` and `name: 신원장`.
  - **REST.**
    - `GET /api/projects`.
    - `POST /api/admin/projects {code,name,copyTemplatesFrom}`.
    - `GET/POST/PATCH /api/admin/projects/{p}/biz` and `/systems`.
    - `PUT /api/admin/users/{id}/biz {bizIds}`.
  - **`Permissions`** (a bean):
    - `boolean canEdit(UserPrincipal u, ItemType type, Long bizId, long createdBy)`:
      - ADMIN: always.
      - VIEWER: never.
      - BUSINESS: only when `type == BIZ_REQ` and `createdBy == u.id()`.
      - BA: GOAL in any 업무, or any type when `bizId ∈ u.bizIds()`.
      - DEV: any type except GOAL, BIZ_REQ and BA_REQ, when `bizId ∈ u.bizIds()`.
    - `boolean canCreate(UserPrincipal u, ItemType type, Long bizId)`: the same rules, except that BUSINESS may create BIZ_REQ in any 업무.
    - `boolean canComment(UserPrincipal u)` is true for every active user, including VIEWER.
    - `void requireAdmin(UserPrincipal u)` throws 403 `FORBIDDEN`.

- [ ] **Step 1: Write the failing tests.** `PermissionsTest` is a parameterized unit test over `(role, type, bizInAssigned, createdByMe) → expected`, with one row for each rule above. These rows must be among them:
  - (BUSINESS, BIZ_REQ, false, true) → true
  - (BUSINESS, BIZ_REQ, true, false) → false
  - (BA, SCREEN, false, false) → false
  - (DEV, BA_REQ, true, false) → false
  - (VIEWER, SCREEN, true, true) → false
  - (BA, GOAL, false, false) → true

  `ProjectAdminTest`:
  - `bootstrapProjectExists`: `GET /api/projects` contains code `SWJ` with name `신원장`.
  - `adminCreatesBizAndAssignsUser`: after the PUT, the next request by that user sees the new `bizIds`.
  - `nonAdminCannotCreateBiz`: 403.
  - `metaListsThirteenItemTypesWithLabels`: `itemTypes` has size 13 and includes `{code:"SCREEN", label:"화면", parent:null}` and `{code:"SCREEN_IO", parent:"SCREEN"}`.
- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement.** The web ProjectPage manages 업무 (code, name, order, active), 현행 시스템, and the 업무 of each user.
- [ ] **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(project): project, 업무, 현행 시스템, permissions, meta`.

---

### Task 4: Templates with 업무 overrides, required fields, value coercion

**Files:**
- Create: `db/migration/V4__templates.sql`, `req/template/*`, `web/src/pages/admin/TemplatesPage.tsx`
- Test: `req/template/{FieldCoercerTest,TemplateServiceTest}.java`

```sql
-- V4__templates.sql
create table template (id bigint generated always as identity primary key, project_id bigint not null references project, item_type text not null,
  statuses jsonb not null default '[]', version int not null default 1, unique (project_id, item_type));
create table template_field (id bigint generated always as identity primary key, template_id bigint not null references template,
  biz_id bigint references biz,                 -- null = project-wide; set = added by that 업무
  key text not null, label text not null, field_type text not null, options jsonb not null default '{}',
  required boolean not null default false, sort_key text collate "C" not null, deleted_at timestamptz, unique (template_id, key));
create table template_hidden (template_id bigint not null references template, biz_id bigint not null references biz, field_key text not null,
  primary key (template_id, biz_id, field_key));
```

**Default template fields.** `DefaultTemplates`, seeded on `ProjectCreatedEvent`, or copied from `copyTemplatesFrom` when that's set. Each field is written key:label:type, and `*` marks a required field.

| Type | Fields |
|---|---|
| GOAL | description:설명:LONG_TEXT |
| BIZ_REQ | content:요구 내용:LONG_TEXT*, requester_dept:요청 부서:TEXT, desired_date:희망 일자:DATE |
| BA_REQ | content:요구사항:LONG_TEXT*, acceptance:완료 기준:LONG_TEXT, priority:우선순위:SELECT[상,중,하] |
| ENTITY | description:설명:LONG_TEXT* |
| ENTITY_ATTR | description:설명:TEXT, identifier:식별자:BOOLEAN, domain:도메인:TEXT |
| SCREEN | screen_type:화면유형:SELECT[조회,등록,처리,출력,팝업]*, menu_path:메뉴 경로:TEXT, job_no:업무번호:TEXT, content:화면 내용:LONG_TEXT*, main_function:주요기능:LONG_TEXT, functions:기능 구분:MULTI_SELECT[조회,등록,수정,삭제,관리,출력,기타] |
| SCREEN_IO | io:입출력:SELECT[입력,출력,입출력]*, data_type:데이터 타입:TEXT, length:길이:NUMBER, mandatory:필수:BOOLEAN, description:설명:TEXT |
| PROGRAM | program_type:프로그램 유형:SELECT[온라인,배치,공통,인터페이스]*, description:설명:LONG_TEXT*, source_path:소스 위치:TEXT |
| PROGRAM_IO | io:입출력:SELECT[입력,출력]*, data_type:데이터 타입:TEXT, length:길이:NUMBER, description:설명:TEXT |
| INTERFACE | sender:송신 시스템:TEXT*, receiver:수신 시스템:TEXT*, method:방식:SELECT[실시간,배치,파일,DB링크]*, cycle:주기:TEXT, description:설명:LONG_TEXT |
| TABLE | description:설명:LONG_TEXT (code = physical name, name = logical name) |
| TABLE_COLUMN | data_type:데이터 타입:TEXT*, length:길이:TEXT, pk:PK:BOOLEAN, nullable:NULL 허용:BOOLEAN, default_value:기본값:TEXT, description:설명:TEXT |
| UNIT_TEST | scenario:테스트 내용:LONG_TEXT*, expected:예상 결과:LONG_TEXT*, result:결과:SELECT[미수행,성공,실패], tested_on:수행일:DATE |

**Interfaces:**
- Produces:
  - **`record FieldDef(String key, String label, FieldType type, Map<String,Object> options, boolean required, Long bizId)`.** `options` is `{"choices":[…]}` for SELECT and MULTI_SELECT, and `{"refType":"PROGRAM"}` for ITEM_REF.
  - **`record ResolvedTemplate(ItemType type, int version, List<String> statuses, List<FieldDef> fields)`.**
  - **`TemplateService`.**
    - `ResolvedTemplate resolve(long projectId, ItemType type, Long bizId)`:
      - `bizId == null` (the 전체 view): project-wide fields only.
      - `bizId` set: project-wide fields minus that 업무's hidden ones, plus that 업무's added fields.
      - Ordered by `sort_key` either way.
    - `seedDefaults(long projectId)` and `copy(long fromProject, long toProject)`.
    - `FieldDef addField(UserPrincipal u, long projectId, ItemType t, String label, FieldType ft, Map options, boolean required, Long bizId)`. New keys are `"f" + id`.
    - `updateField(…, String key, String label, Map options, boolean required)`.
    - `changeType(…, String key, FieldType ft)` throws 409 `FIELD_IN_USE` if any live item has a non-null value for that field. **It is implemented in Task 5**, because the `item` table first exists there. Its endpoint `POST …/fields/{key}/type` also arrives in Task 5.
    - `deleteField(…, key)` is a soft delete, so values stay in the JSON.
    - `setHidden(…, long bizId, Set<String> keys)`, `setStatuses(…, List<String>)` and `reorder(…, List<String> keys)`.
    - Every change bumps `template.version` and publishes `TemplateChangedEvent(long projectId, ItemType type, int version)`.
  - **`FieldCoercer.coerce(FieldDef def, Object raw, CoercionContext ctx) → Object`** returns the canonical JSON value, or `null` for blank. It throws `FieldValueException(String code, String message)`. `CoercionContext` resolves users (`Long userByLoginOrName(String)`) and items (`Long itemByCode(ItemType, String)`).
  - **`FieldCoercer.coerceCore(String field, Object raw, CoreContext ctx)`** handles the core fields:
    - `biz`: 업무 code or name.
    - `system`: name.
    - `origin`: 현행, 신규, CURRENT or NEW.
    - `owner`: same rules as USER.
    - `status`: must be in the template's statuses when the list isn't empty.
    - `code`: trimmed, 1–100 characters, no tab or newline.
  - **REST.**
    - `GET /api/projects/{p}/templates/{type}?biz=<id|>`.
    - Admin: `POST /api/admin/projects/{p}/templates/{type}/fields`, `PATCH …/fields/{key}`, `POST …/fields/{key}/type`, `DELETE …/fields/{key}`, `PUT …/hidden`, `PUT …/statuses`, `PUT …/order`.

- [ ] **Step 1: Write the failing tests**

```java
// FieldCoercerTest — each row: (type, options, raw) → expected or error code
NUMBER: "1,234"→1234; " 12.50 "→12.50; ""→null; 46350 (Integer)→46350; "abc"→INVALID_NUMBER
DATE: "2026-11-24","2026.11.24","2026/11/24","20261124","2026. 11. 24.","2026-11-24 00:00:00" → "2026-11-24"; 46350 (Double, Excel serial)→"2026-11-24"; "2026-13-01"→INVALID_DATE
BOOLEAN: "O","○","●","◎","√","Y","예","1","true"→true; "X","-","0","N","아니오","false"→false; ""→null; "maybe"→INVALID_BOOLEAN
SELECT[조회,등록]: " 조회 "→"조회"; "검색"→INVALID_CHOICE
MULTI_SELECT[조회,등록,출력]: "출력, 조회"→["조회","출력"] (choice order); "조회;출력"; "조회\n출력"; "조회,조회"→["조회"]; "조회,검색"→INVALID_CHOICE
TEXT: "a\r\nb"→"a\nb"; "a_x000D_\nb"→"a\nb"; "​가 나"→"가 나"
USER: "ba1"→id(ba1); unique display name→id; display name shared by two users→AMBIGUOUS_USER; "nobody"→UNKNOWN_USER
ITEM_REF{refType:PROGRAM}: existing code→id; "NOPE"→UNKNOWN_ITEM
core status with statuses [작성중,검토중]: "검토중"→ok; "완료"→INVALID_STATUS
// TemplateServiceTest extends IntegrationTest
@Test void seededDefaultsForNewProject() { /* new project → resolve(SCREEN,null).fields keys start [screen_type, menu_path, job_no, content, main_function, functions]; screen_type.required */ }
@Test void bizOverrideAddsAndHides() { /* add "결재 단계" for 증거금; hide menu_path for 증거금 → resolve(SCREEN,MG) has 결재 단계 and lacks menu_path; resolve(SCREEN,AC) has menu_path and lacks 결재 단계; resolve(SCREEN,null) lacks 결재 단계 */ }
@Test void versionBumpsAndEventPublished() { /* addField → version+1; @RecordApplicationEvents contains TemplateChangedEvent */ }
@Test void copyTemplatesFromProject() { /* project B created with copyTemplatesFrom=A → B has A's added field */ }
```

- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement.**
  - The boolean ON and OFF sets are the WINGS `_MARK_ON` and `_MARK_OFF` sets. Any single character outside OFF counts as ON.
  - Excel serial dates count from 1899-12-30.
  - Text cleanup removes `​‌﻿`, maps ` ` and `　` to a space, removes `_x000D_`, and normalizes line endings to `\n`.
  - The web TemplatesPage lists each item type's fields (add, rename, required, choices, delete, drag to reorder), each 업무's added and hidden fields, and the statuses.
- [ ] **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(template): templates with 업무 overrides and value coercion`.

---

### Task 5: Items, batches, codes, sort keys, history

**Files:**
- Create: `db/migration/V5__items.sql`, `req/item/*`
- Modify: `TemplateService` and `AdminTemplateController` (add `changeType`, see Task 4)
- Test: `req/item/{SortKeysTest,ItemServiceTest,HistoryServiceTest,ConcurrentEditTest}.java`

```sql
-- V5__items.sql
create table item (
  id bigint generated always as identity primary key, project_id bigint not null references project, item_type text not null,
  code text not null, name text not null default '', biz_id bigint references biz, system_id bigint references current_system,
  origin text not null default 'CURRENT' check (origin in ('CURRENT','NEW')), owner_id bigint references app_user,
  status text not null default '', parent_id bigint references item, sort_key text collate "C" not null,
  fields jsonb not null default '{}', search_text text not null default '', version bigint not null default 1,
  created_by bigint not null references app_user, created_at timestamptz not null default now(),
  updated_by bigint not null references app_user, updated_at timestamptz not null default now(), deleted_at timestamptz);
create unique index item_code_top on item (project_id, item_type, code) where parent_id is null and deleted_at is null;
create unique index item_code_child on item (parent_id, code) where parent_id is not null and deleted_at is null;
create index item_list on item (project_id, item_type, sort_key) where deleted_at is null;
create index item_parent on item (parent_id) where parent_id is not null;
create index item_search on item using gin (search_text gin_trgm_ops);
create table code_seq (project_id bigint not null, item_type text not null, next_value bigint not null, primary key (project_id, item_type));
create table item_history (
  id bigint generated always as identity primary key, item_id bigint not null references item, batch_id uuid not null,
  changed_by bigint not null references app_user, changed_at timestamptz not null default now(),
  op text not null check (op in ('CREATE','UPDATE','DELETE','RESTORE','MOVE')), field text, old_value jsonb, new_value jsonb);
create index item_history_item on item_history (item_id, id);
```

**Interfaces:**
- Consumes:
  - `Permissions.canEdit`/`canCreate` (Task 3).
  - `TemplateService.resolve`, `FieldCoercer.coerce`/`coerceCore` (Task 4).
- Produces:
  - **`record ItemDto(long id, ItemType type, String code, String name, Long bizId, Long systemId, String origin, Long ownerId, String status, Long parentId, String sortKey, Map<String,Object> fields, long version, long updatedBy, Instant updatedAt)`.**
  - **Batch records.**
    - `record FieldEdit(long itemId, String field, Object value)`
    - `record NewItem(ItemType type, Long parentId, Long afterId, Map<String,Object> values)`: `values` is keyed by field address, and `afterId == null` appends at the end.
    - `record Move(long itemId, Long afterId)`
    - `record Batch(List<NewItem> creates, List<FieldEdit> edits, List<Long> deletes, List<Long> restores, List<Move> moves)`
    - `record Rejection(Integer createIndex, Long itemId, String field, String code, String message)`
    - `record BatchResult(UUID batchId, List<ItemDto> changed, List<ItemDto> deleted, List<Rejection> rejected, List<Long> createdIds)`: `createdIds` is index-aligned with `creates`, and `null` marks a rejected create.
  - **`ItemService.apply(UserPrincipal u, long projectId, Batch b) → BatchResult`.**
    - The whole batch runs in one transaction. Rows are locked with `select … for update` in ascending id order.
    - Each edit changes only its own field: the core column, or a `jsonb_set` of a single key. It bumps `version` and `updated_*`, and recomputes `search_text`.
    - A cell that fails coercion, permission or uniqueness goes into `rejected` with its code, and the rest still applies.
    - More than 10,000 creates plus edits throws 413 `BATCH_TOO_LARGE`.
    - Every applied change writes one `item_history` row with the batch's `batchId`.
    - After commit it publishes `ItemsChangedEvent(long projectId, long userId, BatchResult result)`.
  - **Create rules.**
    - A blank code becomes `autoPrefix + "%04d"` from `code_seq` (upsert, then `returning next_value`).
    - A child takes its parent's `biz_id`, which the client can't edit. Changing a parent's 업무 moves its children too, within the same batch.
    - `origin` defaults to `CURRENT`.
  - **`ItemService.list(long projectId, ItemType type, Long parentId) → List<ItemDto>`** returns live items ordered by `sort_key`.
  - **`ItemService.get(long id)`.**
  - **`SortKeys.between(String a, String b)`** is a port of rocicorp `fractional-indexing` `generateKeyBetween`, using base-62 digits `0-9A-Za-z`.
  - **`SearchText.of(ItemDto, ResolvedTemplate)`** is the lowercase join of code, name, and the TEXT, LONG_TEXT, SELECT and MULTI_SELECT values, separated by spaces.
  - **`HistoryService`.**
    - `List<HistoryEntry> list(long itemId)`.
    - `ItemDto asOf(long itemId, Instant at)`: the current item with every change after `at` rolled back.
    - `BatchResult restoreField(UserPrincipal u, long historyId)`: applies the entry's `old_value` as a new batch.
  - **`record ListPayload(int templateVersion, List<ItemDto> items, List<LinkView> links, Map<Long,Map<String,Integer>> commentCounts, Map<Long,Integer> attachmentCounts)`.** In this task the last three are empty. Tasks 6, 12 and 13 fill them in.
    - This task also creates the `req.link.ItemRef` and `req.link.LinkView` records, exactly as Task 6 specifies them, so that `ListPayload` compiles. Task 6 adds the behaviour.
  - **REST.**
    - `GET /api/projects/{p}/items?type=&parent=` → `ListPayload`. With `&deleted=true` it returns only soft-deleted items of that type, for the 휴지통 view.
    - `GET /api/items/{id}`, `GET /api/items/{id}/history`, `GET /api/items/{id}/as-of?at=`, `POST /api/history/{hid}/restore`.
    - `POST /api/projects/{p}/batch` takes a `Batch` and returns a `BatchResult`. This REST path is for tests and the import; the grid uses the WebSocket.

- [ ] **Step 1: Write the failing tests**

```java
// SortKeysTest
between(null,null)="a0"; between("a0",null)="a1"; between("a1",null)="a2"; between(null,"a0")="Zz"; between("a1","a2")="a1V";
@Test void thousandFrontInsertsStayOrdered() { String first="a0"; List<String> keys=…; for 1000× k=between(null, first) … assert strictly increasing under String.compareTo and max length ≤ 6 }
// ItemServiceTest extends IntegrationTest
@Test void autoCodes() { /* two BA_REQ creates with blank code → "REQ-B-0001","REQ-B-0002" in a fresh project */ }
@Test void codeUniquePerTypeNotProject() { /* SCREEN AC0110 and PROGRAM AC0110 both created; second SCREEN AC0110 → rejected DUPLICATE_CODE */ }
@Test void childCodeUniquePerParent() { /* SCREEN_IO ACCT_NO under S1 and under S2 ok; twice under S1 → DUPLICATE_CODE */ }
@Test void invalidCellRejectedOthersApplied() { /* edits [name="새 이름", fields.screen_type="검색"] → changed has new name, rejected has fields.screen_type INVALID_CHOICE */ }
@Test void viewerEditRejectedForbidden() { }
@Test void baOutsideBizRejected() { /* ba1 (MG) edits an AC item → FORBIDDEN */ }
@Test void childFollowsParentBiz() { /* parent biz AC→MG in one batch → child biz MG; editing child.biz directly → rejected FORBIDDEN */ }
@Test void historyRowsPerChange() { /* edit name twice → history has CREATE + 2 UPDATE rows with old/new */ }
@Test void softDeleteAndRestore() { /* delete → list excludes it, deleted=true lists it, history has DELETE; restore → back in list with the same sort_key, history RESTORE */ }
@Test void restoreAfterCodeReusedIsRejected() { /* delete AC0110; create a new AC0110 (allowed by the partial index); restore the old one → rejected DUPLICATE_CODE */ }
@Test void searchTextRecomputed() { /* edit fields.content="대용증권 평가" → search_text contains "대용증권" */ }
@Test void batchTooLarge() { /* 10,001 edits → 413 BATCH_TOO_LARGE */ }
@Test void changeTypeInUseIs409() { /* SCREEN with fields.job_no="0101" → POST …/fields/job_no/type NUMBER → 409 FIELD_IN_USE; on an unused field → 200 and version+1 */ }
// ConcurrentEditTest (Review Focus #3)
@Test void sameRowDifferentFieldsBothSurvive() { /* 2 threads × 50 iterations, thread A sets name="A-i", thread B sets fields.content="B-i", started by one CountDownLatch → final name="A-49" and content="B-49"; history has 100 UPDATE rows */ }
// HistoryServiceTest
@Test void asOfReturnsPastValues() { /* t0 name=x; advance clock; name=y → asOf(t0+1s).name()=="x" */ }
@Test void restoreFieldAppliesOldValue() { /* restore the y-entry → name=="x", new history row */ }
```

- [ ] **Step 2: Run to verify they fail.**
- [ ] **Step 3: Implement** the items package. `ItemController` serves the list as streamed JSON, so compression applies.
- [ ] **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(item): items, batches, codes, sort keys, history`.

---

### Task 6: Links, 구분, 연결 보기 (server)

**Files:**
- Create: `db/migration/V6__links.sql`, `req/link/*`
- Modify: `ItemController` (fill `ListPayload.links`)
- Test: `req/link/{LinkServiceTest,TraceServiceTest,OriginLabelTest}.java`

```sql
-- V6__links.sql
create table link (id bigint generated always as identity primary key, project_id bigint not null references project, link_type text not null,
  from_id bigint not null references item, to_id bigint not null references item, attrs jsonb not null default '{}',
  created_by bigint not null references app_user, created_at timestamptz not null default now(), unique (link_type, from_id, to_id));
create index link_from on link (from_id);
create index link_to on link (to_id);
```

**Interfaces:**
- Consumes: `LinkType` rules (Task 3), `Permissions` (Task 3), `ItemService`, `item_history` (Task 5).
- Produces:
  - **Records.**
    - `record ItemRef(long id, ItemType type, String code, String name, String origin, String status, Long bizId)`
    - `record LinkView(long id, LinkType type, ItemRef from, ItemRef to, Map<String,Object> attrs)`
  - **`LinkService`.**
    - `LinkView add(UserPrincipal u, LinkType t, long fromId, long toId, Map<String,Object> attrs)`. The caller must be able to edit either endpoint.
      - A self-link throws 400 `LINK_TYPE_MISMATCH`, and so do types not allowed by the rules.
      - A second incoming link beyond `maxIncomingPerTarget` throws 409 `CARDINALITY`.
      - Attributes are validated (`crud` ⊆ {C,R,U,D}; `cardinality` ∈ {1:1, 1:N, N:M}).
    - `void remove(UserPrincipal u, long linkId)` and `LinkView updateAttrs(UserPrincipal u, long linkId, Map attrs)`.
    - Add and remove each write a history row on both endpoints, with field `link.<TYPE>` and value `{"id":<otherItemId>,"code":"…"}`.
    - Each change publishes `LinksChangedEvent(long projectId, List<LinkView> added, List<LinkView> removed)`.
  - **`List<LinkView> forList(long projectId, ItemType type)`** returns the links where either end is a live item of `type` and both ends are live.
  - **`OriginLabel.of(ItemType type, String origin, int incomingReqItemLinks) → String`.**
    - Returns `""` for REQUIREMENT types.
    - Otherwise returns `"신규"` if `origin == "NEW"`, else `"변경"` if `incomingReqItemLinks > 0`, else `"현행"`.
  - **`TraceService.trace(long itemId, int maxDepth) → Trace`**, where `maxDepth` 0 means unlimited.
    - `record Trace(ItemRef root, List<TraceNode> upstream, List<TraceNode> downstream, boolean truncated)`
    - `record TraceNode(ItemRef item, LinkType via, Map<String,Object> attrs, List<TraceNode> children)`
    - Upstream follows only incoming non-lateral links, recursively. Downstream follows only outgoing non-lateral links, recursively.
    - Lateral links (`ERD_REL`) appear only as depth-1 downstream nodes, with no children.
    - Each item appears at most once per direction (a BFS visited set), which also cuts cycles.
    - The walk stops at 2,000 nodes and sets `truncated`.
  - **REST.**
    - `POST /api/links {type,fromId,toId,attrs}`, `PATCH /api/links/{id}`, `DELETE /api/links/{id}`.
    - `GET /api/items/{id}/links` → `List<LinkView>`.
    - `GET /api/items/{id}/trace?depth=` → `Trace`.

- [ ] **Step 1: Write the failing tests**

```java
// OriginLabelTest: (SCREEN,"CURRENT",0)→"현행"; (SCREEN,"CURRENT",2)→"변경"; (SCREEN,"NEW",0)→"신규"; (SCREEN_IO,"CURRENT",1)→"변경"; (BA_REQ,"CURRENT",0)→""
// LinkServiceTest
@Test void rulesEnforced() { /* REFINES BA_REQ→BIZ_REQ → LINK_TYPE_MISMATCH; USES SCREEN→TABLE → LINK_TYPE_MISMATCH; USES PROGRAM→TABLE with crud "CRX" → INVALID_ATTR */ }
@Test void goalCardinality() { /* BIZ_REQ already under GOAL-1; GOAL_REQ from GOAL-2 → CARDINALITY */ }
@Test void historyOnBothEnds() { /* add REQ_ITEM BA→SCREEN → both items have history field "link.REQ_ITEM" */ }
@Test void deletedEndpointHiddenFromList() { /* delete PROGRAM → forList(SCREEN) no longer has the USES link; restore → back */ }
@Test void listPayloadIncludesLinks() { /* GET items?type=SCREEN → links contains the USES and REQ_ITEM links touching screens */ }
// TraceServiceTest — chain GOAL→BIZ_REQ→BA_REQ→S1 ; S1 -USES→ P1 -USES(CRUD "R")→ T1 ; P1 -TESTS→ UT1 ; S2 -USES→ P1 ; P1 -USES→ P2 -USES→ P1 (cycle); E1 -ERD_REL→ E2
@Test void walksUpAndDown() { /* trace(S1): upstream = [BA_REQ[BIZ_REQ[GOAL]]]; downstream = [P1[T1, UT1, P2]] (P2's child P1 cut) */ }
@Test void neverWalksToSiblings() { /* trace(S1) contains no S2 anywhere */ }
@Test void fromTableUpstreamReachesRequirement() { /* trace(T1).upstream path T1←P1←S1←BA_REQ←BIZ_REQ←GOAL and also ←S2 */ }
@Test void lateralOnlyDepthOne() { /* trace(E1).downstream = [E2 with no children] */ }
@Test void depthLimit() { /* trace(S1, 1): upstream [BA_REQ] with no children */ }
@Test void truncatesAt2000() { /* P with 2,100 USES targets → truncated true, node count 2000 */ }
```

- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(link): typed links, 구분, 연결 보기 trace`.

---

### Task 7: WebSocket sync hub

**Files:**
- Create: `req/sync/*`
- Modify: `req/support/IntegrationTest.java`. Add `TestSession.ws()`, which returns a `TestWs` with `send(Map<String,Object>)`, `poll(String t, Duration timeout)` returning the first message of that type (or failing on timeout), and `close()`.
- Test: `req/sync/{SyncHubTest,ListHubUnitTest}.java`

**Protocol.** Text frames carry JSON. Every message has `"t"`.

```
client → server
  {"t":"hello","build":"<id>"}
  {"t":"sub","project":1,"type":"SCREEN","parent":null}      {"t":"unsub", …same keys}
  {"t":"batch","op":"<uuid>","project":1,"batch":{creates,edits,deletes,restores,moves}}
  {"t":"focus","project":1,"type":"SCREEN","parent":null,"item":123,"field":"name"}   (item null = blur)
  {"t":"ping"}
server → client
  {"t":"hello","build":"<id>","reload":<bool>,"user":{"id":7,"name":"김민준","color":"#d9480f"}}
  {"t":"ack","op":"<uuid>","batchId":"…","rejected":[Rejection…],"createdIds":[…]}
  {"t":"items","project":1,"type":"SCREEN","parent":null,"by":7,"batchId":"…","items":[ItemDto…],"deleted":[ids]}
  {"t":"reload","project":1,"type":"SCREEN","parent":null}
  {"t":"links","added":[LinkView…],"removed":[ids]}
  {"t":"presence","project":1,"type":"SCREEN","parent":null,"users":[{"id","name","color","item","field"}]}
  {"t":"template","project":1,"type":"SCREEN","version":3}
  {"t":"comments","item":123,"counts":{"_row":1,"name":2}}            (sent from Task 12)
  {"t":"error","code":"…","message":"…"}    {"t":"pong"}
```

**Interfaces:**
- Consumes: `ItemService.apply` and `ItemsChangedEvent` (Task 5), `LinksChangedEvent` (Task 6), `TemplateChangedEvent` (Task 4), `UserDirectory`, `Permissions`.
- Produces:
  - **Endpoint `/ws`.** `HandshakeAuth` rejects the handshake when there's no authenticated session or when `mustChangePassword` is set. It stores the user id in the session attributes.
  - **`record ListKey(long projectId, ItemType type, Long parentId)`.** A changed item routes to both `(p, type, null)` and `(p, type, item.parentId)`.
  - **`ListHub`.**
    - Each session is wrapped in `ConcurrentWebSocketSessionDecorator(session, sendTimeLimitMs, 2*1024*1024, OverflowStrategy.TERMINATE)`, with `req.sync.send-time-limit-ms: 5000`.
    - Each broadcast is serialized once.
    - Any event changing more than 500 items in one list sends `reload` to that list instead of `items`.
  - **`OpDedup`.** A per-user LRU of the last 1,000 op ids maps each to its serialized ack. A duplicate op resends the stored ack and doesn't apply again.
  - **`PresenceTracker`.**
    - Tracks focus per list key.
    - Flushes `presence` at most once per 100ms per list.
    - Removes a session on close.
    - Colors are `PALETTE[userId % 10]`, with `PALETTE = ["#d9480f","#7048e8","#2b8a3e","#c2255c","#1971c2","#e67700","#0c8599","#5f3dc4","#a61e4d","#364fc7"]`.
  - **`hello.reload`** is true when the client's build differs from the server's, unless either one is `"dev"`.

- [ ] **Step 1: Write the failing tests**

```java
// SyncHubTest extends IntegrationTest — two logged-in WS clients (TestSession.ws() returns a client with blocking poll(type, timeout))
@Test void editReachesOtherSubscriberUnder300ms() { /* A,B sub SCREEN; A sends batch edit name; B.poll("items", 300ms) contains the item with new name; A.poll("ack") has batchId */ }
@Test void unsubscribedDoesNotReceive() { /* C subscribed to PROGRAM gets nothing within 500ms */ }
@Test void duplicateOpAppliedOnce() { /* send same op twice → two identical acks, item_history has one UPDATE row for that batch */ }
@Test void rejectedCellsInAck() { /* viewer1 edits → ack.rejected[0].code == "FORBIDDEN"; no items broadcast */ }
@Test void childSubscriptionScoped() { /* sub SCREEN_IO parent=S1; edit child of S2 → nothing; child of S1 → items */ }
@Test void presenceBroadcast() { /* A focus item X field name → B.poll("presence") has A's id, item X, field "name", color PALETTE[A%10] */ }
@Test void bigBatchSendsReload() { /* REST batch with 501 creates of SCREEN → subscriber gets "reload", not "items" */ }
@Test void handshakeWithoutSessionRejected() { }
@Test void buildMismatchRequestsReload() { /* hello build "0.1.0-1" vs server "0.1.0-2" (test property) → reload true; "dev" → false */ }
@Test void templateChangePushed() { /* admin adds field → subscriber gets {"t":"template","version":n} */ }
// ListHubUnitTest (Review Focus #4)
@Test void stalledSessionTerminatedOthersStillFast() { /* fake WebSocketSession whose sendMessage blocks forever; send-time-limit 200ms in test; broadcast → healthy fake receives within 300ms; stalled one closed within 1s */ }
```

- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(sync): websocket hub with batches, presence, dedup, reload`.

---

### Task 8: Grid core — store, virtualized rendering, navigation, IME-safe editing

**Files:**
- Create: `web/src/sync/{SyncSocket,ListStore}.ts`, `web/src/grid/{Grid.tsx,CellEditor.tsx,cells.tsx,columns.ts,selection.ts}`, `web/src/pages/ListPage.tsx`
- Modify: `AppShell.tsx` (left nav)
  - Groups: 요구사항 (원장 목표, 현업 요구사항, BA 요구사항), 산출물 (엔터티, 화면, 프로그램, 인터페이스, 테이블, 단위테스트), 하위 목록 (속성, 화면 IO 항목, 모듈 IO 항목, 컬럼), 관리.
  - Labels come from `/api/meta`.
- Test: `web/src/sync/ListStore.test.ts`, `web/src/grid/{selection,columns}.test.ts`, `web/e2e/grid-live.spec.ts`

**Interfaces:**
- Consumes:
  - the Task 7 protocol
  - `GET /api/projects/{p}/items` (`ListPayload`), `GET …/templates/{type}?biz=`, `/api/meta`
  - `platform`, `keymap`
- Produces:
  - **`SyncSocket`.**
    - `connect(): void`, `send(msg: ClientMsg): void`, `on<T extends ServerMsg['t']>(t: T, h: (m) => void): () => void`.
    - `state: 'connecting' | 'open' | 'closed'`.
    - Reconnects with backoff 0.5s, 1s, 2s, 4s, then 10s for every later attempt.
    - On `hello.reload === true` it shows the bar "새 버전이 있습니다 · 새로고침" and doesn't reload by itself.
  - **`ListStore`** (`useSyncExternalStore`-compatible).
    - `constructor({project, type, parent?, socket, api})`, `load(): Promise<void>`, `getSnapshot(): ListSnapshot`, `subscribe(cb): () => void`.
    - `applyBatch(b: LocalBatch): string` returns the op id, and `dispose()`.
    - `ListSnapshot = { items: ItemDto[] (by sortKey), byId: Map<number, ItemDto>, links: LinkView[], pending: Map<CellKey, unknown>, rejected: Map<CellKey, {code, message}>, templateVersion: number }`, where `CellKey = \`${itemId}|${field}\``.
    - Optimistic: a pending value overrides the server value for its cell until that op's ack arrives. Server `items` messages replace the base item whenever `version` is greater or equal.
    - Rejected cells roll back to the server value and enter `rejected` for 8 seconds.
    - Creates get temporary negative ids, which `ack.createdIds` maps to real ids.
    - On reconnect: re-`sub`, refetch the list, then resend still-pending batches with the **same op ids**.
    - `reload` triggers a refetch. `template` triggers a template refetch and column rebuild.
  - **`columns.ts`.** `buildColumns(meta, template, type, bizSelected: number | null) → ColumnDef[]` in this order:
    1. row number
    2. `code`, `name`
    3. `biz`, `system`, `구분` (read-only, from `OriginLabel` rules mirrored in `originLabel()`), `owner`, `status` (when statuses aren't empty)
    4. template fields
    5. derived link columns: for each `LinkType` touching `type`, one read-only column per direction labelled with the forward or reverse label
    6. `첨부` and `댓글` count columns (filled in by Tasks 12 and 13)

    `ColumnDef = { key, label, kind: 'core'|'field'|'link'|'count', fieldType?, readOnly, required, width, choices? }`.
  - **`selection.ts`** (pure functions):
    - `type Sel = {anchor: Cell, focus: Cell}` with `Cell = {r, c}`.
    - `move(sel, dr, dc, extend, bounds)`, `range(sel) → {r1, r2, c1, c2}`, `cells(sel) → Cell[]`, `selectAll(bounds)`.
  - **`Grid` component.**
    - Fixed 32px row height.
    - Row and column virtualization with `@tanstack/react-virtual`. Frozen columns are sticky.
    - One hidden `<textarea class="sink">` always holds focus while the grid is active.
    - A printable key, or `compositionstart` (`e.isComposing` / `keyCode 229`), turns the sink into the visible editor over the active cell without clearing it, so IME composition continues inside it.
    - Enter commits and moves down. Tab commits and moves right. Esc cancels. Alt+Enter inserts a newline in LONG_TEXT.
    - SELECT and MULTI_SELECT open a filterable dropdown.
    - Required empty cells get the `--req-missing` background. Rejected cells get a red outline and their message as `title`. Read-only cells use `--surface-2`.
    - `performance.mark('list:first-render')` fires after the first paint with rows.

- [ ] **Step 1: Write the failing tests**

```ts
// ListStore.test.ts (fake socket + fake api)
it('optimistic edit shows immediately and survives an older echo', …)   // applyBatch name='x' → snapshot shows 'x'; server items msg with old name (version same) → still 'x' until ack
it('rejected cell rolls back and is marked', …)                         // ack.rejected for name → value back to server value; rejected has CellKey
it('maps temp ids from ack.createdIds', …)
it('resends pending batches with the same op id after reconnect', …)    // drop socket before ack → reconnect → second send has identical op
it('reload message refetches the list', …)
// selection.test.ts: move clamps to bounds; shift-extend keeps anchor; range normalizes reversed selection; cells() of 2×3 range has 6 cells
// columns.test.ts: SCREEN with biz=null excludes biz-added fields and includes 관련 요구사항, 사용, 단위테스트 link columns; status column absent for SCREEN_IO
```

```ts
// web/e2e/grid-live.spec.ts — two contexts ba1 and dev1 (both 증거금)
test('edit appears for the other user', async ({ browser }) => { /* A edits name of a seeded MG screen; B sees it within 1000ms */ });
test('Korean IME composition starts an edit without losing the first syllable', async ({ page }) => {
  // focus a 화면명 cell (idle, not editing), then via CDP:
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: '가', selectionStart: 1, selectionEnd: 1 }); await cdp.send('Input.insertText', { text: '가' });
  await cdp.send('Input.imeSetComposition', { text: '나', selectionStart: 1, selectionEnd: 1 }); await cdp.send('Input.insertText', { text: '나' });
  await page.keyboard.press('Enter'); await expect(cell(page, row, '화면명')).toHaveText('가나');
});
test('Enter moves down, Tab moves right, Esc cancels', …);
```

- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(grid): live list store, virtualized grid, IME-safe editing`.

---

### Task 9: Grid clipboard, fill-down, fill handle, clear, undo/redo

**Files:**
- Create: `web/src/grid/{tsv,pastePlan,fillPlan,undo}.ts`
- Modify: `Grid.tsx`
- Test: `web/src/grid/{tsv,pastePlan,fillPlan,undo}.test.ts`, `web/e2e/grid-clipboard.spec.ts`

**Interfaces:**
- Produces:
  - **`parseTsv(text: string): string[][]`** follows Excel's rules:
    - Rows split on `\r\n` or `\n`, and cells split on `\t`.
    - A cell that starts with `"` is quoted until the closing `"`, and may contain tabs and newlines. `""` inside it is a literal `"`.
    - One trailing line break is dropped.
  - **`toTsv(rows: string[][]): string`** quotes cells that contain a tab, a newline or `"`, and joins rows with `\r\n`.
  - **`planPaste(sel, clip: string[][], cols: ColumnDef[], rowIds: number[], ctx) → { edits: FieldEdit[], creates: NewItem[] }`.**
    - A 1×1 clip fills the whole selection.
    - Read-only columns are skipped.
    - Columns past the last one are dropped.
    - Rows past the end become creates with `afterId` chained, a child list's parent, and the selected 업무 as the default `biz`.
    - More than 10,000 cells throws `PasteTooLarge`, shown as "한 번에 10,000칸까지 붙여넣을 수 있습니다".
  - **`planFill(source: Range, target: Range, cols: ColumnDef[], rows: ItemDto[], opts: {copyOnly: boolean}) → FieldEdit[]`** is the fill handle (added 2026-11-24 at the user's request). The target extends the source down, up, left or right. Read-only cells are skipped, and the fill stops at the last existing row; it never creates rows.
    - Each column (or row, for a sideways fill) fills on its own. A run of two or more numbers in arithmetic progression continues the step (1, 2 → 3, 4), and so do two or more dates (by their day difference).
    - A single DATE cell steps by one day.
    - A single text ending in digits steps the trailing number and keeps its zero padding: `AC0110` → `AC0111`, `화면9` → `화면10`.
    - Anything else (a single number, plain text, SELECT, BOOLEAN, USER) repeats the source cells in order.
    - `copyOnly` (Ctrl/Cmd held when the drag ends) always repeats.
  - **`nextInSeries(values: unknown[], fieldType, n: number) → unknown[]`** is the pure helper behind `planFill`.
  - **`UndoStack`** holds up to 100 groups.
    - `push(group: {edits: {itemId, field, before, after}[], createdIds: number[], deletedIds: number[]})`.
    - `undo(current: (itemId, field) => unknown) → { batch: Batch, skipped: number }` builds the inverse: creates become deletes, deletes become restores, and each edit gets its `before`. A cell whose current value no longer equals `after` is skipped and counted.
    - `redo(current) → { batch, skipped }`.
  - **Grid actions.**
    - Copy writes `toTsv` of the cells' display text through `platform.writeClipboardText`, and also sets `text/plain` on the copy event.
    - Paste reads `text/plain`.
    - `keymap.fillDown` copies the top row of the selection into the rest of it.
    - **Fill handle.** A 6px square at the bottom-right corner of the selection. Dragging it shows a dashed target outline. On release it applies `planFill` as one batch, which is one undo group. Double-clicking it fills down to the last row of the contiguous block in the column to its left, as in Excel.
    - Delete and Backspace clear the selection, skipping `code` and read-only cells.
    - When an undo skips cells, a toast says "다른 사람이 바꾼 {n}칸은 되돌리지 않았습니다".
    - **Row actions.**
      - `keymap.insertRow`, and the toolbar button 행 추가, create a row after the active row (the new row's `afterId` is the active row).
      - `keymap.deleteRow` soft-deletes the selected rows.
      - While the view has no sort, dragging a row number reorders the rows with `Move` ops.
      - Each of these actions is one undo group.

- [ ] **Step 1: Write the failing tests**

```ts
// tsv.test.ts (Review Focus #2)
expect(parseTsv('a\tb\nc\td\n')).toEqual([['a','b'],['c','d']]);
expect(parseTsv('a\tb\r\nc\td\r\n')).toEqual([['a','b'],['c','d']]);
expect(parseTsv('"line1\nline2"\tx')).toEqual([['line1\nline2','x']]);
expect(parseTsv('"say ""hi"""')).toEqual([['say "hi"']]);
expect(parseTsv('a\t\tb')).toEqual([['a','','b']]);
expect(parseTsv('\r\n')).toEqual([['']]);
expect(parseTsv(toTsv([['a\tb','c"d','e\nf']]))).toEqual([['a\tb','c"d','e\nf']]);
// pastePlan.test.ts
it('1×1 clip fills a 3×2 selection', …); it('skips read-only 구분 column', …); it('creates rows beyond the end with selected biz', …); it('throws PasteTooLarge above 10,000 cells', …)
// grid-clipboard.spec.ts also: Ctrl+- deletes two selected rows and Ctrl+Z brings them back; dragging row 3 above row 1 (no sort) persists after reload
// undo.test.ts
it('inverts edits, creates and deletes', …); it('skips cells changed by someone else and reports the count', …)
// fillPlan.test.ts
expect(nextInSeries([1,2], 'NUMBER', 3)).toEqual([3,4,5]); expect(nextInSeries([5], 'NUMBER', 2)).toEqual([5,5]);
expect(nextInSeries(['2026-11-24'], 'DATE', 2)).toEqual(['2026-11-25','2026-11-26']); expect(nextInSeries(['2026-11-01','2026-11-08'], 'DATE', 1)).toEqual(['2026-11-15']);
expect(nextInSeries(['AC0110'], 'TEXT', 2)).toEqual(['AC0111','AC0112']); expect(nextInSeries(['화면9'], 'TEXT', 1)).toEqual(['화면10']);
expect(nextInSeries(['조회'], 'SELECT', 2)).toEqual(['조회','조회']); expect(nextInSeries(['a','b'], 'TEXT', 3)).toEqual(['a','b','a']);
it('copyOnly repeats a numeric series', …); it('skips read-only columns and stops at the last row', …)
```

```ts
// grid-clipboard.spec.ts
test('paste three rows from Excel including a Korean date', …) // clipboard '화면A\t2026. 11. 24.\r\n…' into name/희망 일자 of BIZ_REQ → stored and shown as 2026-11-24
test('Ctrl+D fills down and Ctrl+Z undoes it in one step', …)
test('dragging the fill handle continues AC0110 to AC0113 and one Ctrl+Z undoes it', …)
```

- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(grid): excel clipboard, fill-down, clear, undo/redo`.

---

### Task 10: Columns, sort, filter, group, saved views, 업무 filter, find & replace, 열 추가, 줄 높이

**Files:**
- Create: `db/migration/V7__views.sql`, `req/view/*`, `web/src/grid/{viewModel,findReplace}.ts`, `web/src/grid/{FindBar,AddColumnDialog}.tsx`
- Modify: `Grid.tsx`, `ListPage.tsx`, `web/src/keymap.ts` (add `find: 'Mod+F'`, `replace: ['Mod+H','Mod+Shift+H']`), `req/template/{TemplateService,TemplateController}.java`
- Test: `req/view/SavedViewTest.java`, `req/template/BizFieldTest.java`, `web/src/grid/{viewModel,findReplace}.test.ts`, `web/e2e/grid-find.spec.ts`

```sql
-- V7__views.sql
create table saved_view (id bigint generated always as identity primary key, project_id bigint not null references project, item_type text not null,
  name text not null, owner_id bigint references app_user, biz_id bigint references biz, config jsonb not null,
  created_by bigint not null references app_user, updated_at timestamptz not null default now(),
  check ((owner_id is null) <> (biz_id is null)));
```

**Interfaces:**
- Produces:
  - **`ViewState`.** `{ columns: {key, width, hidden}[] (order), frozen: number, sort: {key, dir: 'asc'|'desc'}[], filters: Filter[], groupBy: string | null, rowLines: 1 | 3 }`.
  - **줄 높이 (row height toggle).** The toolbar button 줄 높이 switches `rowLines` between 1 (32px rows, one line, ellipsis) and 3 (72px rows, up to three lines with `line-clamp`). Every row in a list has the same height, so virtualization stays cheap. Saved views keep the setting.
  - **`Filter`.** `{ key, op: 'contains'|'eq'|'neq'|'empty'|'notEmpty'|'in'|'gt'|'lt'|'between', value? }`.
  - **`computeRows(items, view, cols, ctx) → Row[]`**, where `Row = {kind:'item', item} | {kind:'group', key, label, count}`.
    - Text compares with `Intl.Collator('ko', {numeric: true, sensitivity: 'base'})`.
    - Numbers and dates compare by value. Empty values sort last.
    - The top-bar 업무 selection adds an implicit `biz in [id]` filter.
    - When the 업무 changes, the columns are rebuilt with `buildColumns(…, bizSelected)`.
    - `performance.measure('view:compute', …)` wraps each run.
  - **Header interactions.** Drag an edge to resize, drag the header to reorder, click to sort (Shift+click adds a sort key). The column menu has 숨기기, 여기까지 고정, 필터, 그룹, and 정렬 해제.
  - **Saved views.**
    - `GET/POST /api/projects/{p}/views?type=`, `PATCH/DELETE /api/views/{id}`.
    - Personal views (`owner_id`) can be edited only by their owner. Shared 업무 views (`biz_id`) can be edited by BA in that 업무 and by ADMIN.
    - The last view used per list is kept in `localStorage['req.view.<type>']`, wrapped in try/catch.
  - **찾기·바꾸기 (find & replace).** `keymap.find` opens the `FindBar` above the grid, and `keymap.replace` opens it with the replace row.
    - The scope is the current selection when it covers more than one cell; otherwise it is every visible row and column of the current view.
    - Options: 대소문자 구분 (off by default) and 칸 전체 일치 (off by default).
    - Next and previous (Enter / Shift+Enter) move the active cell to the next match. Matches are highlighted, and the bar shows "{i}/{n}".
    - 모두 바꾸기 replaces in `code`, `name`, TEXT and LONG_TEXT cells only. It skips read-only cells, sends one batch (the 10,000-cell limit applies) and makes one undo group. A toast reports "{n}칸 바꿈" plus "{m}칸은 바꾸지 못했습니다" for rejected cells.
    - `findMatches(rows, cols, query, opts) → Cell[]` and `planReplace(matches, rows, cols, query, replacement, opts) → FieldEdit[]` are pure functions.
  - **열 추가 (BA adds a column to their own 업무).** The column menu has 열 추가 when a 업무 is selected in the top bar. With 전체 selected it is disabled, with the tooltip "업무를 선택하면 열을 추가할 수 있습니다".
    - `AddColumnDialog` asks for 이름, 형식 (TEXT, LONG_TEXT, NUMBER, DATE, SELECT, MULTI_SELECT, USER, BOOLEAN), 선택지 and 필수.
    - Server endpoints:
      - `POST /api/projects/{p}/templates/{type}/biz-fields?biz=<id>` → `FieldDef`.
      - `PATCH …/biz-fields/{key}` (label, options, required).
      - `DELETE …/biz-fields/{key}` (soft delete).
    - Allowed for ADMIN, and for BA when `biz ∈ u.bizIds()`. Everyone else gets 403 `FORBIDDEN`.
    - They only touch fields whose `biz_id` is that 업무. A project-wide field gives 403 `FORBIDDEN`.
    - They reuse `TemplateService.addField/updateField/deleteField`, so the version bump and `TemplateChangedEvent` happen as for admins. The grid rebuilds its columns from the `template` push.
    - The new column header gets a small 업무 mark, with the tooltip "증거금 업무에서 추가한 열".

- [ ] **Step 1: Write the failing tests**

```ts
// viewModel.test.ts
it('sorts Korean names in 가나다 order and codes numerically', …) // ['다','가','나'] → 가,나,다 ; ['화면10','화면2'] → 화면2, 화면10 ; ['AC0210','AC0110'] → AC0110, AC0210
it('contains filter is case-insensitive and matches Hangul substrings', …)
it('groups by status with counts', …)
it('empty values sort last in both directions', …)
it('filters and sorts 20,000 rows in under 200ms', …) // generated items, contains-filter + 2-key sort; assert performance.now() delta < 200
```

```java
// SavedViewTest: personalViewOnlyOwner; sharedBizViewEditableByBaOfThatBiz; viewerCannotCreateShared; checkConstraintRejectsBothNull
// BizFieldTest: baAddsFieldToOwnBiz (resolve(SCREEN, MG) has it, resolve(SCREEN, AC) does not, version+1); baCannotAddToOtherBiz → 403;
//   devCannotAdd → 403; baCannotEditProjectWideField → 403; baRenamesAndDeletesOwnBizField
```

```ts
// findReplace.test.ts
it('finds Hangul substrings case-insensitively within the selection only', …); it('whole-cell match', …)
it('planReplace touches only code/name/TEXT/LONG_TEXT and skips read-only cells', …)
// grid-find.spec.ts: Ctrl+H, replace "전표" with "회계전표" in 화면명 → cells updated, one Ctrl+Z restores all;
//   ba1 adds column "결재 단계" with 증거금 selected → dev1 in 증거금 sees the new column without reload; 줄 높이 toggle shows 3 lines
```

- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(grid): column ops, sort/filter/group, saved views, find & replace, add column, row height`.

---

### Task 11: Presence, detail panel, child rows, link editor, 연결 보기, history UI

**Files:**
- Create:
  - `web/src/panels/{DetailPanel,InfoTab,ChildrenTab,LinksTab,TraceTree,HistoryTab}.tsx`
  - `web/src/pages/{ItemPage,TracePage}.tsx`
- Modify:
  - `Grid.tsx`: presence outlines and name tags; link chips that open 연결 보기.
  - `ListPage.tsx`: viewer avatars in the header; the detail drawer.
- Test: `web/e2e/{detail-panel,trace,presence}.spec.ts`, `web/src/panels/TraceTree.test.tsx`

**Interfaces:**
- Consumes: the Task 6 REST endpoints (`/links`, `/trace`), the Task 5 history endpoints, Task 7 presence, `ListStore`.
- Produces:
  - **Routes.**
    - `/items/:id` opens the full-page detail.
    - `/items/:id/trace` opens a full-page 연결 보기.
    - `keymap.openDetail` opens the drawer, and `openDetailWindow` calls `platform.openWindow('/items/:id')`.
  - **`DetailPanel`** has a header (code, name, type label, 구분 pill, status) and these tabs:
    - **정보:** every column as a form. Edits go through the same `ListStore.applyBatch` path.
    - **하위 항목:** for types with children, a nested `Grid` over `ListStore({type: child, parent: id})`.
    - **연결:** `TraceTree` plus a link editor. To add a link: pick a link type from the ones valid for this item, search for the target by code or name (`/api/projects/{p}/search` once Task 16 exists; until then a filter over the loaded list), then add. Each link can be removed, and `crud` / `cardinality` attributes can be edited.
    - **이력:** each history row with a 되돌리기 button (`POST /api/history/{hid}/restore`), plus an "이 시점 보기" date-time picker (`/as-of`).
    - **댓글** and **첨부** tabs come from Tasks 12 and 13.
  - **`TraceTree`.** The upstream section (위로) and the downstream section (아래로) are grouped by item type label. Each node shows code, name, 구분 pill, status and the link label. Clicking a node re-roots the tree on it. A depth selector offers 전체, 1, 2 and 3. When `truncated` is set, the tree shows "2,000개까지만 표시했습니다".
  - **Presence.** Header avatars show the users viewing the list. A cell another user focuses gets a 2px outline in their color and a name tag.
  - **휴지통.** A list toolbar toggle shows the deleted items of the type (`items?deleted=true`) in a read-only grid. Each row has a 복원 button (`restores` in a batch), and a restore whose code has been reused shows the `DUPLICATE_CODE` message.

- [ ] **Step 1: Write the failing tests**

```ts
// TraceTree.test.tsx: renders upstream and downstream groups from a fixture Trace; clicking a node calls onReroot(id); truncated notice shown
// detail-panel.spec.ts: open SCREEN detail → 정보 edit name → grid cell updates; 하위 항목 add SCREEN_IO ACCT_NO → appears in 화면 IO 항목 flat list with parent code
// trace.spec.ts: add USES S1→P1 in 연결 tab → 사용 column chip P1 appears in S1's row; clicking the chip opens 연결 보기 rooted at P1 with S1 upstream
// presence.spec.ts: ba1 focuses a cell → dev1 sees outline with tag "ba1" display name within 1000ms
// history restore: change name twice, restore first → name back, new history row
// trash: delete a row with Ctrl+- → it shows in 휴지통 → 복원 → back in the list at its old position
```

- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(ui): detail panel, child rows, link editor, 연결 보기, presence`.

---

### Task 12: Comments on rows and cells

**Files:**
- Create: `db/migration/V8__comments.sql`, `req/comment/*`, `web/src/panels/CommentsTab.tsx`
- Modify:
  - `ItemController`: `ListPayload.commentCounts`.
  - `ListHub`: send the `comments` message.
  - `Grid.tsx`: a corner triangle on cells with an open thread, a count on the row number, and `keymap.comment` to open the composer for the active cell.
  - `ListPage.tsx`: a 댓글 panel with 열림 / 해결됨 / 나를 언급 filters.
- Test: `req/comment/CommentServiceTest.java`, `web/e2e/comments.spec.ts`

```sql
-- V8__comments.sql
create table comment_thread (id bigint generated always as identity primary key, project_id bigint not null references project,
  item_id bigint not null references item, field text, anchor jsonb, resolved_at timestamptz, resolved_by bigint references app_user,
  created_by bigint not null references app_user, created_at timestamptz not null default now());
create index comment_thread_open on comment_thread (item_id) where resolved_at is null;
create table comment (id bigint generated always as identity primary key, thread_id bigint not null references comment_thread,
  author_id bigint not null references app_user, body text not null, mentions bigint[] not null default '{}',
  created_at timestamptz not null default now(), edited_at timestamptz, deleted_at timestamptz);
create index comment_search on comment using gin (body gin_trgm_ops);
```

**Interfaces:**
- Produces:
  - **Mention tokens.** A mention is written in the body as `@[표시이름](user:<id>)`. `Mentions.extract(String body) → List<Long>` fills `mentions`. The web composer offers @-autocomplete from `GET /api/users?q=`, which this task adds and which returns id, login, displayName and department.
  - **`CommentService`.**
    - `ThreadView create(UserPrincipal u, long itemId, String field, String body)`: a null `field` is a row comment.
    - `CommentView reply(u, threadId, body)`.
    - `edit(u, commentId, body)` and `delete(u, commentId)`: author only.
    - `resolve(u, threadId)` and `reopen(u, threadId)`: the thread creator, editors of the item, and ADMIN.
    - `List<ThreadView> forItem(long itemId)`.
    - `Map<Long, Map<String,Integer>> openCounts(long projectId, ItemType type)`: the key `"_row"` counts row threads.
    - Each change publishes `CommentsChangedEvent(long projectId, ItemType type, Long parentId, long itemId, Map<String,Integer> counts)`.
    - `phase 2` will hook notifications here; no bell in this phase.
  - **REST.** `GET/POST /api/items/{id}/comments`, `POST /api/threads/{t}/comments`, `PATCH/DELETE /api/comments/{c}`, `POST /api/threads/{t}/resolve` and `/reopen`.

- [ ] **Step 1: Write the failing tests.** `CommentServiceTest`:
  - `cellThreadCountsInListPayload`: a thread on `fields.content` gives counts `{fields.content:1}`.
  - `resolvedNotCounted`.
  - `reopenCountsAgain`.
  - `mentionsExtracted`: `"@[김민준](user:12) 확인"` gives `[12]`.
  - `viewerCanComment`.
  - `cannotEditOthersComment`: 403.
  - `countsPushedOverWs`: a subscriber gets `{"t":"comments","item":…,"counts":{"fields.content":1}}`.

  `comments.spec.ts`: ba1 comments on a cell with Shift+F2, and dev1 sees the corner triangle and the thread.
- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(comment): row and cell comment threads with mentions`.

---

### Task 13: Attachments

**Files:**
- Create: `db/migration/V9__attachments.sql`, `req/attachment/*`, `web/src/panels/AttachmentsTab.tsx`
- Modify:
  - `ItemController`: `ListPayload.attachmentCounts`.
  - `Grid.tsx`: pasting an image with no text onto a row uploads it to that row's item as `스크린샷 yyyy-MM-dd HHmmss.png`.
  - `CommentsTab.tsx`: images pasted or dropped in the composer attach to the comment.
- Test: `req/attachment/AttachmentServiceTest.java`, `web/e2e/attachments.spec.ts`

```sql
-- V9__attachments.sql
create table blob_file (sha256 text primary key, size bigint not null, created_at timestamptz not null default now());
create table attachment (id bigint generated always as identity primary key, project_id bigint not null references project,
  item_id bigint references item, comment_id bigint references comment, sha256 text not null references blob_file,
  file_name text not null, content_type text not null, size bigint not null,
  uploaded_by bigint not null references app_user, uploaded_at timestamptz not null default now(),
  removed_at timestamptz, removed_by bigint references app_user, check ((item_id is null) <> (comment_id is null)));
create index attachment_item on attachment (item_id) where removed_at is null;
```

**Interfaces:**
- Produces:
  - **`BlobStore`** (`req.storage.dir`, default `./data/files`).
    - `StoredBlob put(InputStream in)` streams through SHA-256 into a temp file in the same folder, then moves it atomically to `<dir>/<sha[0..2]>/<sha[2..4]>/<sha>` unless that file already exists.
    - `Path path(String sha256)`.
  - **`ContentTypes.of(String fileName)`.** By extension: png, jpg/jpeg, gif, webp and bmp map to `image/*`, pdf maps to `application/pdf`, and anything else (svg included) is `application/octet-stream`. The client's declared type is ignored.
  - **`ContentDisposition.header(String fileName, boolean inline)`** returns `inline|attachment; filename="<ascii fallback>"; filename*=UTF-8''<RFC 5987 percent-encoded>`.
  - **`AttachmentService`.**
    - `AttachmentView addToItem(UserPrincipal u, long itemId, MultipartFile f)`: needs `canEdit`, except that BUSINESS may attach to their own BIZ_REQ.
    - `addToComment(u, commentId, f)`: needs `canComment` and authorship of the comment.
    - `remove(u, id)` and `restore(u, id)`.
    - `List<AttachmentView> list(long itemId)` and `Map<Long,Integer> counts(long projectId, ItemType type)`.
    - History rows use field `attachments`, with `{id, fileName}` as `new_value` on add and as `old_value` on remove.
    - A file over `req.attachments.max-size` gets 413 `FILE_TOO_LARGE`. `spring.servlet.multipart.max-file-size` and `max-request-size` follow the same value.
  - **REST.**
    - `POST /api/items/{id}/attachments` and `POST /api/comments/{id}/attachments` (multipart field `file`).
    - `GET /api/items/{id}/attachments`.
    - `GET /api/attachments/{id}`: inline for `image/*` and `application/pdf`, otherwise a download. Always sends `X-Content-Type-Options: nosniff` and `Cache-Control: private, max-age=86400`.
    - `DELETE /api/attachments/{id}` and `POST /api/attachments/{id}/restore`.
  - **`BlobGc`.** Every day at 03:00 it deletes blob files and `blob_file` rows that no `attachment` row references.
  - **`AttachmentsTab`.** Has a drop zone, paste support and a file picker. It shows image thumbnails with `loading="lazy"` that open full size, opens PDFs in a new window via `platform.openWindow`, and downloads other files.

- [ ] **Step 1: Write the failing tests**

```java
@Test void sameContentStoredOnce() { /* two uploads of identical bytes → two attachment rows, one blob_file row, one file on disk */ }
@Test void koreanFileNameHeader() { /* upload "화면 설명서.pdf" → GET header contains "filename*=UTF-8''%ED%99%94%EB%A9%B4%20%EC%84%A4%EB%AA%85%EC%84%9C.pdf" and "inline" */ }
@Test void svgIsDownloadedNotInline() { /* "a.svg" → content-type application/octet-stream, "attachment" */ }
@Test void tooLargeIs413() { /* test property req.attachments.max-size=1KB; 2KB upload → 413 FILE_TOO_LARGE */ }
@Test void removeKeepsBlobAndWritesHistory() { /* remove → list empty, blob still on disk, history field "attachments" old_value has fileName; restore → listed again */ }
@Test void businessAttachesToOwnBizReqOnly() { /* biz1 own BIZ_REQ → 200; other's BIZ_REQ → 403 */ }
@Test void viewerAttachesToOwnCommentOnly() { }
@Test void listPayloadHasCounts() { }
```

`attachments.spec.ts` sets a PNG on the clipboard through `page.evaluate` with `ClipboardItem`, then presses Ctrl+V on a row. It expects the 첨부 count to show 1 and the 첨부 tab to show a thumbnail.

- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(attachment): files on items and comments with paste-to-attach`.

---

### Task 14: Excel export

**Files:**
- Create: `req/excel/{XlsxExporter,ExportSpec,ExportController}.java`
- Modify: `ListPage.tsx` (an 엑셀 내보내기 button that posts the visible rows and columns, then saves the file with `platform.saveFile`)
- Test: `req/excel/XlsxExporterTest.java`, `req/excel/ExportControllerTest.java`

**Interfaces:**
- Produces:
  - **`record ExportSpec(long projectId, ItemType type, List<Long> itemIds, List<String> columns, Map<String,Integer> widths)`.** `columns` holds the column keys from `buildColumns`, link columns included.
  - **`XlsxExporter.write(OutputStream out, ExportSpec spec, UserPrincipal u)`.**
    - One sheet named after the type label (sanitized, at most 31 characters).
    - Row 1 holds the column labels in bold and is frozen. Column width is the pixel width ÷ 7.
    - Rows follow the order of `itemIds`.
    - Cell values by type:
      - NUMBER: a number cell.
      - DATE: a date cell formatted `yyyy-mm-dd`.
      - BOOLEAN: `Y` or empty.
      - MULTI_SELECT: joined with `, `.
      - USER: display name. ITEM_REF: code.
      - Link columns: the other end's codes joined with `, `.
      - 구분: the `OriginLabel` text.
      - 첨부: file names joined with `, `.
  - **`POST /api/projects/{p}/export`** takes an `ExportSpec` body without `projectId` and returns xlsx. The default file name is `{프로젝트명}_{라벨}_{yyyyMMdd}.xlsx` (KST), sent through `ContentDisposition.header(…, false)`.

- [ ] **Step 1: Write the failing tests.**
  - `XlsxExporterTest` reads the output back with fastexcel-reader and checks:
    - the header labels are 화면 ID, 화면명, …
    - the length 12 from a SCREEN_IO NUMBER field comes back as a numeric cell
    - the DATE `2026-11-24` comes back as a date cell
    - MULTI_SELECT reads `조회, 출력`
    - the 사용 link column reads `P1, P2`
    - the 구분 column reads `변경` for a screen with a REQ_ITEM link
    - the sheet name is `화면`
    - rows follow `itemIds` order
  - `ExportControllerTest`: the `Content-Disposition` header has `filename*=UTF-8''` plus the encoded `신원장_화면_20261124.xlsx`, with the clock fixed at 2026-11-24 KST.
- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(excel): export lists to xlsx with template layout`.

---

### Task 15: Excel import wizard with WINGS presets

**Files:**
- Create: `db/migration/V10__import_mappings.sql`, the rest of `req/excel/*`, `web/src/pages/ImportPage.tsx`
- Test: `req/excel/{ImportServiceTest,ImportPresetsTest,CellTextTest}.java`, `web/e2e/import.spec.ts`

```sql
-- V10__import_mappings.sql
create table import_mapping (id bigint generated always as identity primary key, project_id bigint not null references project,
  item_type text not null, name text not null, header_signature text not null, config jsonb not null,
  created_by bigint not null references app_user, updated_at timestamptz not null default now(), unique (project_id, item_type, name));
```

**Interfaces:**
- Consumes: `ItemService.apply` (as one system batch), `FieldCoercer`, `TemplateService.resolve`.
- Produces:
  - **Request record.**
    ```java
    record ImportRequest(int sheet, int headerRow /*1-based, 0 = none*/, int dataStartRow, ItemType type,
      List<ColumnMap> mapping /* ColumnMap(int col /*0-based*/, String target /* field address or "parent" */) */,
      boolean matchOnCode, boolean createMissing, Map<String,Object> defaults /* e.g. biz, system, origin */,
      String skipIfContains /* nullable */, String preset /* nullable */)
    ```
  - **`CellText.clean(Object raw) → Object`.** It removes `_x000D_`, maps `\r\n` and `\r` to `\n`, removes `​‌﻿`, maps ` ` and `　` to a space, and trims. Numbers pass through as numbers.
  - **`ImportService`.**
    - `ImportUpload upload(u, projectId, MultipartFile)` stores the file at `req.storage.dir/imports/<uuid>.xlsx` with a 1-hour TTL (cleanup runs every 10 minutes). It returns `{importId, sheets:[{index, name, rowCount, colCount, sample: first 20 rows as strings}], suggested: ImportRequest|null}`. The suggestion comes from a saved `import_mapping` whose `header_signature` matches, or from header labels that equal template labels or core labels (화면ID→code, 화면명→name, 업무→biz, 담당자→owner, 상태→status).
    - `ImportPreview preview(u, UUID id, ImportRequest r)` returns `{rows:[{rowNum, action:"CREATE"|"UPDATE"|"SKIP"|"ERROR", code, changes:{target:[old,new]}, errors:[{target, code, message}], note}], summary:{create, update, skip, error}}` and writes nothing.
    - `ImportResult commit(u, UUID id, ImportRequest r)` runs as one transaction and one batch. Error rows are skipped and reported. It returns the summary plus `batchId`, and broadcasting follows the Task 7 rules (`reload` above 500 items).
    - `saveMapping(u, projectId, type, name, ImportRequest)`.
  - **Row rules.**
    - A row with blank code and blank name is SKIP.
    - A row whose code or name contains `skipIfContains` is SKIP.
    - Matching is by code within the type, and also by parent for child types. The `parent` target resolves the parent code in `type.parent()`, and an unknown parent is ERROR `UNKNOWN_PARENT`.
    - UPDATE changes only mapped targets whose cell is non-blank, because blank means no change.
    - When `createMissing` is false, a row with an unknown code is SKIP with the note `목록에 없는 항목`.
  - **`ImportPresets`.**
    - **`WINGS_SCREEN_LIST`** (spec §6.12).
      - Type SCREEN, `headerRow` 1, `dataStartRow` 2, `matchOnCode` and `createMissing` both true, `skipIfContains: "예시"`, defaults `origin: CURRENT`.
      - Columns are found by header text:
        - code: one of 화면ID, 화면id, 화면번호, 화면아이디
        - name: 화면명
        - `fields.job_no`: 업무번호
    - **`WINGS_SCREEN_INFO`.**
      - Type SCREEN, every sheet, `matchOnCode` true, `createMissing` false.
      - Default columns I=code, M=`fields.content`, N=`fields.main_function`, O–U=`fields.functions`. The ImportPage lets the user change the letters.
      - A data row is any row whose column I matches an existing screen code after removing whitespace and upper-casing.
      - `functions` gets the choice 조회, 등록, 수정, 삭제, 관리, 출력 or 기타 for each column O–U whose mark is ON, using the Task 4 BOOLEAN mark rules. Text that isn't a mark (e.g. `일부`) also counts as ON.
      - Its 판정 columns are never mapped (spec §6.4).
  - **ImportPage wizard** has these steps: 파일, 시트·머리글, 열 매핑 (with preset buttons "WINGS 전체화면목록" and "WINGS 화면설명"), 미리보기 (virtualized, with error rows first and a filter), and 반영. After 반영 it shows the summary and a link to the list.

- [ ] **Step 1: Write the failing tests.** Every fixture xlsx is generated in the test with the fastexcel writer, and none comes from `reference_project`.

```java
@Test void createThenUpdateByCode() { /* import [AC0110,전표입력] → CREATE; re-import [AC0110,전표 입력] → UPDATE name only */ }
@Test void blankCellDoesNotClear() { /* existing menu_path "회계>전표"; import row with blank menu_path → unchanged */ }
@Test void invalidSelectRowIsErrorOthersCommit() { /* row 3 screen_type "검색" → ERROR INVALID_CHOICE; rows 2,4 committed */ }
@Test void childRowsResolveParent() { /* SCREEN_IO import with parent column "AC0110" → children under AC0110; "NOPE" → UNKNOWN_PARENT */ }
@Test void previewWritesNothing() { }
@Test void commitIsOneTransaction() { /* inject failure after half the rows (test hook) → no rows written */ }
@Test void mappingSavedAndSuggestedByHeaderSignature() { }
// ImportPresetsTest
@Test void wingsScreenListByHeaderAliasesSkipsExamples() { /* headers 팀명|화면번호|업무번호|화면명 ; rows (예시팀, AC9999 예시, …) skipped; (회계팀, AC0110, 0101, 전표입력) → code AC0110 name 전표입력 job_no "0101" */ }
@Test void wingsScreenInfoLooseCodesAndMarks() { /* existing AC0110; sheet row I=" ac 0110 ", M="전표를 입력", N="저장", O="O", P="X", T="●", U="일부" → content "전표를 입력", main_function "저장", functions ["조회","출력","기타"]; row with unknown code → SKIP "목록에 없는 항목" */ }
// CellTextTest: "_x000D_" removal, "　" → space, numbers untouched
```

`import.spec.ts`: upload a generated 전체화면목록, choose the preset, preview 3 CREATE rows, apply them, and check that the 화면 list shows them with 구분 현행.

- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(excel): import wizard with saved mappings and WINGS presets`.

---

### Task 16: Search

**Files:**
- Create: `req/search/*`
- Modify: `AppShell.tsx` (a search box in the top bar, focused with `keymap.search`, with a dropdown of results grouped by type; Enter opens the detail, and each result has a 연결 보기 action)
- Modify: `LinksTab.tsx` (the target picker switches to this endpoint)
- Test: `req/search/SearchServiceTest.java`

**Interfaces:**
- Produces:
  - **`SearchService.search(long projectId, String q, Set<ItemType> types, int limit) → SearchResult`.**
    - `SearchResult(List<ItemHit> items, List<CommentHit> comments)`.
    - `ItemHit(ItemRef item, String snippet)` and `CommentHit(long threadId, ItemRef item, String snippet)`.
    - `q` is trimmed and lowercased, and `\`, `%` and `_` are escaped.
    - The query is `search_text ILIKE '%'||:q||'%' ESCAPE '\'` over live items.
    - Ordering: exact code match first, then code prefix, then `similarity(search_text, :q)` descending.
    - Comments use `body ILIKE` on non-deleted comments.
    - The default limit is 50 and the maximum is 200.
  - **REST:** `GET /api/projects/{p}/search?q=&types=SCREEN,PROGRAM&limit=`.

- [ ] **Step 1: Write the failing tests**

```java
@Test void twoSyllableHangulSubstring() { /* item name "통합화면조회" → search "화면" finds it (Review Focus #1) */ }
@Test void threeSyllableUsesTrigramIndex() { /* in a txn: set local enable_seqscan=off; EXPLAIN of the search SQL for "증거금" mentions item_search */ }
@Test void wildcardsAreLiteral() { /* names "100%달성" and "100달성" → q "100%" finds only the first; q "_" finds nothing without an underscore */ }
@Test void exactCodeFirst() { /* codes AC0110 and XAC0110Y → q "ac0110" → AC0110 first */ }
@Test void deletedExcluded() { }
@Test void commentsFound() { }
```

- [ ] **Step 2: Run to verify they fail.** **Step 3: Implement.** **Step 4: Run tests to verify they pass.**
- [ ] **Step 5: Commit.** `feat(search): trigram search across items and comments`.

---

### Task 17: Offline bundle for Linux and Windows, backup scripts, install guide

**Files:**
- Create:
  - `gradle.properties` (JRE coordinates below), root `build.gradle.kts` tasks
  - `dist/bin/{req.sh,req.cmd,backup.sh,backup.cmd}`, `dist/config/application.yml`, `dist/docs/INSTALL.md`
  - `scripts/smoke-linux-bundle.sh`
- Test: `web/e2e/offline.spec.ts`, the Gradle task `checkNoExternalUrls`, the Gradle task `checkBundleSize`

```properties
# gradle.properties — Temurin 25 JRE, release jdk-25.0.5.1+2 (verify sha256 before use)
jre.linux.url=https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jre_x64_linux_hotspot_25.0.5.1_2.tar.gz
jre.linux.sha256=2edef9e4f81ec5ee426d023336d4cfbd7b4644e99884e7a73a6a867b70b17acf
jre.windows.url=https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jre_x64_windows_hotspot_25.0.5.1_2.zip
jre.windows.sha256=3260a1b9899f30ac80d737daafc053042c525249f52d066101fbf81d78d73f25
```

**Interfaces:**
- Produces:
  - **JRE download tasks** (`downloadJreLinux`, `downloadJreWindows`). They cache in `~/.gradle/req-jre/` and fail on a sha256 mismatch.
  - **`bundleLinux`** produces `build/dist/req-<version>-linux-x64.tar.gz`, containing:
    ```
    req/app/req.jar
    req/runtime/…              (the JRE, unpacked)
    req/bin/req.sh, req/bin/backup.sh
    req/config/application.yml, req/config/jvm.options
    req/docs/INSTALL.md
    req/data/                  (empty)
    req/logs/                  (empty)
    ```
    `bundleWindows` produces `req-<version>-windows-x64.zip` with the same layout and `.cmd` scripts. `bundle` runs both, then `checkBundleSize`.
  - **`bin/req.sh` and `bin\req.cmd`.** Each resolves its own folder and runs:
    ```
    runtime/bin/java @config/jvm.options -jar app/req.jar --spring.config.additional-location=file:config/
    ```
    `jvm.options` defaults to `-Xms1g -Xmx4g -XX:+UseG1GC -Dfile.encoding=UTF-8 -Duser.timezone=Asia/Seoul`.
  - **`config/application.yml`** has Korean comments and covers these keys:
    - `server.port: 8080`
    - `spring.datasource.url/username/password`
    - commented-out `server.ssl.bundle` (PKCS12 path and password, for the company certificate)
    - `req.storage.dir: ./data/files`
    - `req.bootstrap.admin-password`
    - `req.attachments.max-size: 200MB`
    - `logging.file.name: logs/req.log`
  - **`bin/backup.sh` and `bin\backup.cmd`.**
    - Run `pg_dump -Fc` into `<BACKUP_DIR>/req-YYYYMMDD-HHMM.dump`, then archive `req.storage.dir` next to it.
    - Keep the newest 14 of each.
    - Read `PG_BIN`, `PGHOST`, `PGUSER`, `PGDATABASE` and `BACKUP_DIR` from the environment. The password comes from `PGPASSFILE`.
  - **`INSTALL.md`** (Korean) covers:
    - Installing PostgreSQL 16 from its offline installer.
    - Creating the database with UTF8 encoding and a UTF-8 locale. Hangul trigram support is checked at startup, and the server refuses to start with a message that names LC_CTYPE.
    - Editing `config/application.yml` and starting the server. To run it as a service, a systemd unit on Linux, or a Task Scheduler "at startup" entry on Windows.
    - Scheduling backups with cron or Task Scheduler, and the restore steps (`pg_restore`, unpacking the files).
    - Upgrading: stop, replace `app/` and `runtime/`, start. Migrations run on their own.
  - **`checkNoExternalUrls`** scans `web/dist/**` for `https?://`. The allowlist is `http://www.w3.org/2000/svg`, `http://www.w3.org/1999/xlink` and `http://www.w3.org/XML/1998/namespace`. The build fails and lists any other hit. `bundle` depends on it.
  - **`checkBundleSize`** fails if any file in `build/dist` is 157,286,400 bytes or larger.

- [ ] **Step 1: Write the failing tests**

```ts
// web/e2e/offline.spec.ts (Review Focus: no internet at runtime)
test('the app makes no request outside its own origin', async ({ page }) => {
  const outside: string[] = [];
  await page.route('**/*', r => { const u = new URL(r.request().url()); if (u.host !== '127.0.0.1:18080') { outside.push(u.href); return r.abort(); } return r.continue(); });
  await loginAs(page, 'ba1'); /* open 화면 list, a detail panel, 연결 보기, the import page, trigger an export */
  expect(outside).toEqual([]);
});
```

`scripts/smoke-linux-bundle.sh` runs these steps:
1. Unpack the Linux bundle.
2. `podman pod create --name req-smoke --network none`.
3. Run `postgres:16` in the pod (with `POSTGRES_PASSWORD`).
4. Run the bundle in a `debian:bookworm-slim` container in the pod. The bundle folder is mounted, and `config/application.yml` points at `127.0.0.1:5432`.
5. `podman exec` runs `bash -c 'until (echo > /dev/tcp/127.0.0.1/8080) 2>/dev/null; do sleep 1; done'` with a 120s timeout, then fetches `/actuator/health` with the bundled JRE's `java` and a one-line `HttpClient` script (`java Health.java`). It expects `UP`.
6. Tear down the pod.

`docs/DEVELOPMENT.md` gets a note that the Windows bundle is checked by hand on a Windows PC: unzip it, run `bin\req.cmd`, log in.

- [ ] **Step 2: Run to verify they fail.** `./gradlew bundle` fails because the tasks don't exist yet.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run tests to verify they pass.**
  - `./gradlew bundle` creates both archives, and `ls -l build/dist` shows each under 150MB.
  - `scripts/smoke-linux-bundle.sh` prints `UP`.
  - `npx playwright test offline.spec.ts` passes.
- [ ] **Step 5: Commit.** `build: offline linux/windows bundles, backup scripts, install guide`.

---

### Task 18: Load and performance verification

**Files:**
- Create: `loadtest/build.gradle.kts`, `loadtest/src/main/java/req/loadtest/LoadTest.java`, `web/e2e/perf.spec.ts`, `docs/perf/phase1.md`
- Modify: `settings.gradle.kts` (include `:loadtest`)

**Interfaces:**
- Consumes: the REST and WebSocket APIs only. The load test is plain Java 25 using `java.net.http` (`HttpClient`, `WebSocket`) and virtual threads, with no Spring.
- Produces:
  - **`./gradlew :loadtest:run --args="--base http://host:8080 --admin admin:<pw> --setup --users 500 --seed 20000 --editors 50 --duration 120s"`.**
    - `--setup` creates users `load001` to `load500` (BA in 증거금) and completes their first password change.
    - `--seed` creates N SCREEN rows in 증거금 through `POST /api/projects/{p}/batch`, in chunks of 2,000.
    - The run logs every user in, opens 500 WebSockets, says hello and subscribes to SCREEN.
    - Each of the `editors` users edits a random row's `fields.menu_path` every 2 seconds. The value is `lt:<epochNanos>:<userId>`.
    - Every client records the latency from that embedded timestamp to its receipt.
    - At the end it prints connected, disconnects, errors, edits sent, and propagation p50, p95 and p99. It exits non-zero if connected is under 500, errors are above 0, or p95 is 300ms or more.
  - **`perf.spec.ts`** is tagged `@perf` and runs against a server seeded with 20,000 screens. It checks two things:
    - navigating to `/lists/SCREEN` until `performance.mark('list:first-render')` takes under 1000ms
    - typing a filter value until the next `view:compute` measure ends takes under 200ms
  - **`docs/perf/phase1.md`** is a results table with these columns: date, server spec, users, rows, first render, filter, p50, p95, p99, pass.

- [ ] **Step 1: Write the load test and perf spec.** The pass/fail thresholds above are their assertions.
- [ ] **Step 2: Run them on a dev machine.** First `./gradlew :server:bootTestRun --args=--spring.profiles.active=e2e`, then `./gradlew :loadtest:run --args="… --setup --seed 20000"`, then `npx playwright test --grep @perf`. Expected: both pass. If either fails, profile and fix the bottleneck in the task that owns it (usually Task 7 serialization, or Task 8/10 rendering), then rerun.
- [ ] **Step 3: Record the results** in `docs/perf/phase1.md`, including the machine spec.
- [ ] **Step 4: Commit.** `test(perf): 500-user websocket load test and 20k-row list perf check`.

---

## Self-review notes (run by the plan author)

**Spec coverage** (§7 phase 1, plus the 2026-11-24 revisions):

| Spec item | Task |
|---|---|
| accounts and roles | 2 |
| 업무 and 현행 시스템 | 3 |
| project | 3 |
| templates with 업무 overrides and required fields | 4 |
| items with 구분 | 5, 6 |
| child rows | 5, 11 |
| links, including 사용·매핑 | 6 |
| 연결 보기 | 6, 11 |
| history | 5, 11 |
| attachments | 13 |
| grid with live sync and presence | 7–11 |
| comments on rows and cells | 12 |
| Excel import with WINGS presets | 15 |
| Excel export | 14 |
| search | 16 |
| bundle | 17 |
| §6.13 security defaults | 2 |
| §6.14 targets | 18 |
| §6.17 Tauri readiness | 1 (platform, keymap, build id), 7 (hello), 11 (openWindow routes) |

**Intentionally left to later phases:**
- **Phase 2:** notifications and the bell (comments store mentions now); requirement statuses as a workflow (they are plain status values here); 영향확인 flags; the 추적표; rich-text requirement bodies; the 현행 baseline.
- **Phase 3:** documents.
- **Phase 4:** ERD diagrams.
