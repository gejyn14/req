package req.comment;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

class CommentServiceTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(5);

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired PlatformTransactionManager txManager;

    private final List<TestWs> sockets = new ArrayList<>();
    private UserPrincipal admin;
    private long p;
    private String bizCode;
    private long bizId;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        bizCode = "C" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))""")
                .param(p).param(bizCode).param(bizCode).param(p).update();
        bizId = jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(bizCode).query(Long.class).single();
    }

    @AfterEach
    void closeSockets() {
        sockets.forEach(TestWs::close);
    }

    // ---- helpers

    private long create(long project, ItemType type, Long parent) {
        Map<String, Object> values = new HashMap<>();
        values.put("name", "댓글 대상");
        if (parent == null && type != ItemType.GOAL) values.put("biz", bizId);
        BatchResult r = items.apply(admin, project, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(),
                List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private long baReq() {
        return create(p, ItemType.BA_REQ, null);
    }

    private void deleteItem(long id) {
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of())).rejected()).isEmpty();
    }

    private void restoreItem(long id) {
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(), List.of(id), List.of())).rejected()).isEmpty();
    }

    private static Map<String, Object> threadBody(String field, String body) {
        var m = new HashMap<String, Object>();
        m.put("field", field);
        m.put("body", body);
        return m;
    }

    private JsonNode comment(TestSession s, long itemId, String field, String body) {
        TestResponse r = s.post("/api/items/" + itemId + "/comments", threadBody(field, body));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    private JsonNode counts(TestSession s, ItemType type, long itemId) {
        TestResponse r = s.get("/api/projects/" + p + "/items?type=" + type.name());
        assertThat(r.status()).isEqualTo(200);
        return r.json().path("commentCounts").path(String.valueOf(itemId));
    }

    private long idOf(TestSession s) {
        return s.get("/api/auth/me").json().path("id").asLong();
    }

    private TestWs open(TestSession s) {
        TestWs ws = s.ws();
        sockets.add(ws);
        ws.send(Map.of("t", "hello", "build", "dev"));
        ws.poll("hello", WAIT);
        return ws;
    }

    private static void sub(TestWs ws, long project, ItemType type, Long parent) {
        var m = new LinkedHashMap<String, Object>();
        m.put("t", "sub");
        m.put("project", project);
        m.put("type", type.name());
        m.put("parent", parent);
        ws.send(m);
        ws.send(Map.of("t", "ping"));
        ws.poll("pong", WAIT);
    }

    // ---- counts

    @Test
    void cellThreadCountsInListPayload() {
        TestSession ba = user(Role.BA, bizCode);
        long id = baReq();
        JsonNode t = comment(ba, id, "fields.content", "이 내용 확인 부탁드립니다");
        assertThat(t.path("field").asString()).isEqualTo("fields.content");
        assertThat(t.path("item").path("id").asLong()).isEqualTo(id);
        assertThat(t.path("comments").get(0).path("body").asString()).isEqualTo("이 내용 확인 부탁드립니다");

        JsonNode c = counts(ba, ItemType.BA_REQ, id);
        assertThat(c.size()).isEqualTo(1);
        assertThat(c.path("fields.content").asInt()).isEqualTo(1);
    }

    @Test
    void rowThreadsCountUnderRowKey() {
        TestSession ba = user(Role.BA, bizCode);
        long id = baReq();
        comment(ba, id, null, "행 전체 의견");
        comment(ba, id, null, "또 하나");
        comment(ba, id, "name", "이름 의견");
        JsonNode c = counts(ba, ItemType.BA_REQ, id);
        assertThat(c.path("_row").asInt()).isEqualTo(2);
        assertThat(c.path("name").asInt()).isEqualTo(1);
    }

    @Test
    void resolvedNotCounted() {
        TestSession ba = user(Role.BA, bizCode);
        long id = baReq();
        long thread = comment(ba, id, "fields.content", "확인").path("id").asLong();
        TestResponse r = ba.post("/api/threads/" + thread + "/resolve", Map.of());
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path("resolvedAt").isNull()).isFalse();
        assertThat(counts(ba, ItemType.BA_REQ, id).isMissingNode()).isTrue();
    }

    @Test
    void reopenCountsAgain() {
        TestSession ba = user(Role.BA, bizCode);
        long id = baReq();
        long thread = comment(ba, id, "fields.content", "확인").path("id").asLong();
        assertThat(ba.post("/api/threads/" + thread + "/resolve", Map.of()).status()).isEqualTo(200);
        TestResponse r = ba.post("/api/threads/" + thread + "/reopen", Map.of());
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path("resolvedAt").isNull()).isTrue();
        assertThat(counts(ba, ItemType.BA_REQ, id).path("fields.content").asInt()).isEqualTo(1);
    }

    @Test
    void countsScopedToTheProject() {
        TestSession ba = user(Role.BA, bizCode);
        long other = projects.createProject("Q" + UUID.randomUUID().toString().substring(0, 8), "다른 프로젝트", null);
        long foreign = create(other, ItemType.GOAL, null);
        comment(admin(), foreign, null, "다른 프로젝트");
        long mine = create(p, ItemType.GOAL, null);
        comment(ba, mine, null, "이 프로젝트");
        JsonNode all = ba.get("/api/projects/" + p + "/items?type=GOAL").json().path("commentCounts");
        assertThat(all.has(String.valueOf(foreign))).isFalse();
        assertThat(all.path(String.valueOf(mine)).path("_row").asInt()).isEqualTo(1);
    }

    @Test
    void singleItemCounts() {
        TestSession ba = user(Role.BA, bizCode);
        long id = baReq();
        comment(ba, id, "fields.content", "하나");
        comment(ba, id, null, "둘");
        JsonNode c = ba.get("/api/items/" + id + "/comment-counts").json();
        assertThat(c.path("fields.content").asInt()).isEqualTo(1);
        assertThat(c.path("_row").asInt()).isEqualTo(1);
    }

    // ---- mentions and bodies

    @Test
    void mentionsExtracted() {
        assertThat(Mentions.ids("@[김민준](user:12) 확인")).containsExactly(12L);
        assertThat(Mentions.ids("@[a](user:3) @[b](user:1) @[a again](user:3) @[x](user:) [y](user:4) @[z](user:99999999999999999999)"))
                .containsExactly(3L, 1L);

        TestSession ba = user(Role.BA, bizCode);
        TestSession other = user(Role.DEV);
        TestSession third = user(Role.VIEWER);
        long otherId = idOf(other);
        long thirdId = idOf(third);
        long id = baReq();
        String body = "@[누구](user:" + thirdId + ") @[없는 사람](user:999999999) @[박개발](user:" + otherId + ") 확인 @[다시](user:" + thirdId + ")";
        JsonNode c = comment(ba, id, null, body).path("comments").get(0);
        assertThat(c.path("mentions").valueStream().map(JsonNode::asLong).toList()).containsExactly(thirdId, otherId);
        assertThat(c.path("body").asString()).isEqualTo(body);
    }

    @Test
    void bodyIsTrimmedAndLimited() {
        TestSession ba = user(Role.BA, bizCode);
        long id = baReq();
        assertThat(comment(ba, id, null, "  앞뒤 공백  \n").path("comments").get(0).path("body").asString()).isEqualTo("앞뒤 공백");
        TestResponse blank = ba.post("/api/items/" + id + "/comments", threadBody(null, "  \n\t "));
        assertThat(blank.status()).isEqualTo(400);
        assertThat(blank.json().path("code").asString()).isEqualTo("INVALID_BODY");
        TestResponse missing = ba.post("/api/items/" + id + "/comments", threadBody(null, null));
        assertThat(missing.json().path("code").asString()).isEqualTo("INVALID_BODY");
        TestResponse tooLong = ba.post("/api/items/" + id + "/comments", threadBody(null, "가".repeat(10_001)));
        assertThat(tooLong.status()).isEqualTo(400);
        assertThat(tooLong.json().path("code").asString()).isEqualTo("INVALID_BODY");
        assertThat(ba.post("/api/items/" + id + "/comments", threadBody(null, "가".repeat(10_000))).status()).isEqualTo(200);
    }

    @Test
    void fieldMustAddressACellOfTheItem() {
        TestSession ba = user(Role.BA, bizCode);
        long id = baReq();
        for (String bad : List.of("fields.nope", "link.REQ_ITEM", "attachments", "originLabel", "count:comments", "rowNum", "")) {
            TestResponse r = ba.post("/api/items/" + id + "/comments", threadBody(bad, "x"));
            assertThat(r.status()).as(bad).isEqualTo(400);
            assertThat(r.json().path("code").asString()).as(bad).isEqualTo("INVALID_FIELD");
        }
        for (String ok : List.of("code", "name", "biz", "system", "origin", "owner", "status", "fields.acceptance")) {
            assertThat(ba.post("/api/items/" + id + "/comments", threadBody(ok, "x")).status()).as(ok).isEqualTo(200);
        }
        long screen = create(p, ItemType.SCREEN, null);
        long io = create(p, ItemType.SCREEN_IO, screen);
        TestResponse status = ba.post("/api/items/" + io + "/comments", threadBody("status", "x"));
        assertThat(status.json().path("code").asString()).isEqualTo("INVALID_FIELD"); // a child has no status
        assertThat(ba.post("/api/items/" + 999_999_999L + "/comments", threadBody(null, "x")).status()).isEqualTo(404);
    }

    // ---- permissions

    @Test
    void viewerCanComment() {
        TestSession viewer = user(Role.VIEWER);
        long id = baReq();
        JsonNode t = comment(viewer, id, "fields.content", "조회자도 의견을 남깁니다");
        long thread = t.path("id").asLong();
        TestResponse reply = viewer.post("/api/threads/" + thread + "/comments", Map.of("body", "답글도"));
        assertThat(reply.status()).isEqualTo(200);
        assertThat(viewer.get("/api/items/" + id + "/comments").json().get(0).path("comments").size()).isEqualTo(2);
    }

    @Test
    void cannotEditOthersComment() {
        TestSession author = user(Role.BA, bizCode);
        TestSession other = user(Role.BA, bizCode);
        long id = baReq();
        long c = comment(author, id, null, "원래 글").path("comments").get(0).path("id").asLong();

        TestResponse edit = other.patch("/api/comments/" + c, Map.of("body", "남의 글 고치기"));
        assertThat(edit.status()).isEqualTo(403);
        assertThat(edit.json().path("code").asString()).isEqualTo("FORBIDDEN");
        TestResponse del = other.delete("/api/comments/" + c, null);
        assertThat(del.status()).isEqualTo(403);
        assertThat(del.json().path("code").asString()).isEqualTo("FORBIDDEN");
        TestResponse adminEdit = admin().patch("/api/comments/" + c, Map.of("body", "관리자도 못 고침"));
        assertThat(adminEdit.status()).isEqualTo(403);

        TestResponse mine = author.patch("/api/comments/" + c, Map.of("body", "고친 글"));
        assertThat(mine.status()).isEqualTo(200);
        assertThat(mine.json().path("body").asString()).isEqualTo("고친 글");
        assertThat(mine.json().path("editedAt").isNull()).isFalse();
    }

    @Test
    void resolveByCreatorEditorsAndAdminOnly() {
        TestSession creator = user(Role.VIEWER);
        TestSession editor = user(Role.BA, bizCode);
        TestSession dev = user(Role.DEV, bizCode); // DEV cannot edit a BA 요구사항
        TestSession otherBa = user(Role.BA); // no 업무 of the item
        long id = baReq();
        long t1 = comment(creator, id, null, "하나").path("id").asLong();

        for (TestSession s : List.of(dev, otherBa)) {
            TestResponse r = s.post("/api/threads/" + t1 + "/resolve", Map.of());
            assertThat(r.status()).isEqualTo(403);
            assertThat(r.json().path("code").asString()).isEqualTo("FORBIDDEN");
        }
        assertThat(creator.post("/api/threads/" + t1 + "/resolve", Map.of()).status()).isEqualTo(200);
        assertThat(dev.post("/api/threads/" + t1 + "/reopen", Map.of()).status()).isEqualTo(403);
        assertThat(editor.post("/api/threads/" + t1 + "/reopen", Map.of()).status()).isEqualTo(200);
        assertThat(editor.post("/api/threads/" + t1 + "/resolve", Map.of()).status()).isEqualTo(200);
        assertThat(admin().post("/api/threads/" + t1 + "/reopen", Map.of()).status()).isEqualTo(200);
        JsonNode t = creator.get("/api/items/" + id + "/comments").json().get(0);
        assertThat(t.path("resolvedAt").isNull()).isTrue();
    }

    // ---- deleted comments and items

    @Test
    void deletedCommentShowsAsDeletedAndAnEmptiedThreadGoes() {
        TestSession ba = user(Role.BA, bizCode);
        long id = baReq();
        JsonNode t = comment(ba, id, "fields.content", "첫 글");
        long thread = t.path("id").asLong();
        long first = t.path("comments").get(0).path("id").asLong();
        long second = ba.post("/api/threads/" + thread + "/comments", Map.of("body", "둘째 글")).json().path("id").asLong();

        assertThat(ba.delete("/api/comments/" + first, null).status()).isEqualTo(200);
        JsonNode shown = ba.get("/api/items/" + id + "/comments").json().get(0).path("comments");
        assertThat(shown.get(0).path("deleted").asBoolean()).isTrue();
        assertThat(shown.get(0).path("body").isNull()).isTrue();
        assertThat(shown.get(1).path("body").asString()).isEqualTo("둘째 글");
        assertThat(counts(ba, ItemType.BA_REQ, id).path("fields.content").asInt()).isEqualTo(1);
        assertThat(ba.patch("/api/comments/" + first, Map.of("body", "되살리기")).status()).isEqualTo(404);

        assertThat(ba.delete("/api/comments/" + second, null).status()).isEqualTo(200);
        assertThat(ba.get("/api/items/" + id + "/comments").json().size()).isZero();
        assertThat(counts(ba, ItemType.BA_REQ, id).isMissingNode()).isTrue();
        assertThat(threadIds(ba, "state=open")).doesNotContain(thread);
        assertThat(ba.post("/api/threads/" + thread + "/comments", Map.of("body", "빈 스레드에 답글")).status()).isEqualTo(404);
    }

    @Test
    void threadsOfDeletedItemsAndOfChildrenOfDeletedParentsAreLeftOutUntilRestored() {
        TestSession ba = user(Role.BA, bizCode);
        long req = baReq();
        long screen = create(p, ItemType.SCREEN, null);
        long io = create(p, ItemType.SCREEN_IO, screen);
        long reqThread = comment(ba, req, null, "요구사항").path("id").asLong();
        long ioThread = comment(ba, io, "name", "항목").path("id").asLong();

        deleteItem(req);
        deleteItem(screen); // takes its IO rows along
        assertThat(counts(ba, ItemType.BA_REQ, req).isMissingNode()).isTrue();
        assertThat(ba.get("/api/projects/" + p + "/items?type=SCREEN_IO").json().path("commentCounts").has(String.valueOf(io))).isFalse();
        assertThat(threadIds(ba, "state=open")).doesNotContain(reqThread);
        assertThat(ba.get("/api/projects/" + p + "/threads?type=SCREEN_IO").json().valueStream().map(n -> n.path("id").asLong()).toList())
                .doesNotContain(ioThread);
        assertThat(ba.post("/api/items/" + req + "/comments", threadBody(null, "삭제된 항목")).status()).isEqualTo(404);

        restoreItem(req);
        restoreItem(screen);
        assertThat(counts(ba, ItemType.BA_REQ, req).path("_row").asInt()).isEqualTo(1);
        assertThat(ba.get("/api/projects/" + p + "/items?type=SCREEN_IO").json().path("commentCounts").path(String.valueOf(io))
                .path("name").asInt()).isEqualTo(1);
        assertThat(threadIds(ba, "state=open")).contains(reqThread);
    }

    // ---- the list panel

    private List<Long> threadIds(TestSession s, String query) {
        TestResponse r = s.get("/api/projects/" + p + "/threads?type=BA_REQ&" + query);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json().valueStream().map(n -> n.path("id").asLong()).toList();
    }

    @Test
    void listPanelFiltersOpenResolvedAndMentionsOfMeNewestActivityFirst() {
        TestSession ba = user(Role.BA, bizCode);
        TestSession dev = user(Role.DEV, bizCode);
        long devId = idOf(dev);
        long a = baReq();
        long b = baReq();
        long older = comment(ba, a, "fields.content", "오래된 스레드").path("id").asLong();
        clock.advance(Duration.ofMinutes(1));
        long mention = comment(ba, b, null, "@[박개발](user:" + devId + ") 봐 주세요").path("id").asLong();
        clock.advance(Duration.ofMinutes(1));
        long resolved = comment(ba, a, "name", "해결할 것").path("id").asLong();
        assertThat(ba.post("/api/threads/" + resolved + "/resolve", Map.of()).status()).isEqualTo(200);
        clock.advance(Duration.ofMinutes(1));
        ba.post("/api/threads/" + older + "/comments", Map.of("body", "다시 활동")); // now the newest activity

        List<Long> open = threadIds(ba, "state=open");
        assertThat(open).contains(older, mention).doesNotContain(resolved);
        assertThat(open.indexOf(older)).isLessThan(open.indexOf(mention));
        assertThat(threadIds(ba, "state=resolved")).contains(resolved).doesNotContain(older, mention);
        assertThat(threadIds(dev, "mentioned=me")).containsExactly(mention);
        assertThat(threadIds(ba, "mentioned=me")).doesNotContain(mention);

        JsonNode first = ba.get("/api/projects/" + p + "/threads?type=BA_REQ&state=open").json().get(0);
        assertThat(first.path("id").asLong()).isEqualTo(older);
        assertThat(first.path("item").path("id").asLong()).isEqualTo(a);
        assertThat(first.path("item").path("code").asString()).isNotBlank();
        assertThat(first.path("item").path("name").asString()).isEqualTo("댓글 대상");
        assertThat(first.path("field").asString()).isEqualTo("fields.content");
        assertThat(ba.get("/api/projects/" + p + "/threads?type=BA_REQ&state=both").status()).isEqualTo(400);
    }

    // ---- live counts

    @Test
    void countsPushedOverWs() {
        TestSession ba = user(Role.BA, bizCode);
        TestSession watcher = user(Role.DEV, bizCode);
        long id = baReq();
        TestWs ws = open(watcher);
        sub(ws, p, ItemType.BA_REQ, null);

        long thread = comment(ba, id, "fields.content", "실시간").path("id").asLong();
        JsonNode m = ws.poll("comments", WAIT);
        assertThat(m.path("item").asLong()).isEqualTo(id);
        assertThat(m.path("counts").size()).isEqualTo(1);
        assertThat(m.path("counts").path("fields.content").asInt()).isEqualTo(1);

        ba.post("/api/threads/" + thread + "/resolve", Map.of());
        JsonNode after = ws.poll("comments", WAIT);
        assertThat(after.path("item").asLong()).isEqualTo(id);
        assertThat(after.path("counts").size()).isZero();
    }

    @Test
    void childCountsGoToTheFlatListAndTheParentsList() {
        TestSession ba = user(Role.BA, bizCode);
        long screen = create(p, ItemType.SCREEN, null);
        long io = create(p, ItemType.SCREEN_IO, screen);
        TestWs flat = open(ba);
        sub(flat, p, ItemType.SCREEN_IO, null);
        TestWs byParent = open(user(Role.DEV, bizCode));
        sub(byParent, p, ItemType.SCREEN_IO, screen);

        comment(ba, io, null, "하위 항목");
        assertThat(flat.poll("comments", WAIT).path("item").asLong()).isEqualTo(io);
        assertThat(byParent.poll("comments", WAIT).path("counts").path("_row").asInt()).isEqualTo(1);
    }

    @Test
    void restoringAnItemPushesItsCounts() {
        TestSession ba = user(Role.BA, bizCode);
        long id = baReq();
        comment(ba, id, "fields.content", "복원 후에도");
        deleteItem(id);
        TestWs ws = open(ba);
        sub(ws, p, ItemType.BA_REQ, null);
        restoreItem(id);
        JsonNode m = ws.poll("comments", WAIT);
        assertThat(m.path("item").asLong()).isEqualTo(id);
        assertThat(m.path("counts").path("fields.content").asInt()).isEqualTo(1);
    }

    // ---- performance

    /**
     * openCounts at volume: 3,000 items, 30,000 threads of which 300 open, 90,000 comments. The plan reaches the open threads
     * through the partial index and never scans comment or comment_thread in full. Rolled back, statistics included.
     */
    @Test
    void openCountsUsesThePartialIndex() {
        long other = projects.createProject("E" + UUID.randomUUID().toString().substring(0, 8), "실행 계획", null);
        long uid = admin.id();
        String plan = new TransactionTemplate(txManager).execute(status -> {
            status.setRollbackOnly();
            jdbc.sql("""
                    insert into item (project_id, item_type, code, name, sort_key, created_by, updated_by)
                    select ?, 'SCREEN', 'X' || g, 'n', lpad(g::text, 8, '0'), ?, ? from generate_series(1, 3000) g""")
                    .param(other).param(uid).param(uid).update();
            jdbc.sql("""
                    insert into comment_thread (project_id, item_id, field, resolved_at, created_by)
                    select ?, i.id, case when g % 2 = 0 then null else 'name' end, case when g % 100 = 0 then null else now() end, ?
                    from (select id, row_number() over (order by id) as n from item where project_id = ?) i
                    cross join generate_series(1, 10) g""")
                    .param(other).param(uid).param(other).update();
            jdbc.sql("""
                    insert into comment (thread_id, author_id, body)
                    select t.id, ?, 'b' from comment_thread t cross join generate_series(1, 3) g where t.project_id = ?""")
                    .param(uid).param(other).update();
            jdbc.sql("analyze item").update();
            jdbc.sql("analyze comment_thread").update();
            jdbc.sql("analyze comment").update();
            return String.join("\n", jdbc.sql("explain " + CommentRepository.OPEN_COUNTS_SQL)
                    .param(other).param(ItemType.SCREEN.name()).query(String.class).list());
        });
        assertThat(plan).contains("comment_thread_open");
        assertThat(plan).doesNotContainPattern("Seq Scan on comment(_thread)?\\b");
    }
}
