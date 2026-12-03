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
import org.springframework.context.ApplicationContext;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

/** Threads on a text range of an item's co-edited document: the anchor's checks, the thread's life, and its notes. */
class RangeCommentTest extends IntegrationTest {

    /** Bytes of a Yjs relative position, as the browser encodes them. */
    private static final String START = "AQLSj4P5BgIA";
    private static final String END = "AQLSj4P5Bgr/";
    /** Another place in the same document, as after a join wrote the words again. */
    private static final String START2 = "AQKL6qXuDxQA";
    private static final String END2 = "AQKL6qXuDyH/";
    private static final Duration WAIT = Duration.ofSeconds(5);

    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Autowired List<LaneHandler> lanes;
    @Autowired ApplicationContext context;

    private final List<TestWs> sockets = new ArrayList<>();
    private UserPrincipal admin;
    private long p;
    private String bizCode;
    private long bizId;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        bizCode = "D" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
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

    private long item(ItemType type) {
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, Map.of("name", "문서 댓글 대상", "biz", bizId))),
                List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private static Map<String, Object> range(String start, String end, String quote) {
        var m = new LinkedHashMap<String, Object>();
        m.put("kind", "range");
        m.put("start", start);
        m.put("end", end);
        m.put("quote", quote);
        return m;
    }

    private static Map<String, Object> thread(String field, String body, Object anchor) {
        var m = new HashMap<String, Object>();
        m.put("field", field);
        m.put("body", body);
        m.put("anchor", anchor);
        return m;
    }

    private JsonNode made(TestSession s, long itemId, String body, Object anchor) {
        TestResponse r = s.post("/api/items/" + itemId + "/comments", thread(null, body, anchor));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    private JsonNode counts(TestSession s, long itemId) {
        return s.get("/api/projects/" + p + "/items?type=SCREEN").json().path("commentCounts").path(String.valueOf(itemId));
    }

    private static JsonNode me(TestSession s) {
        return s.get("/api/auth/me").json();
    }

    private static String mention(JsonNode user) {
        return "@[" + user.path("displayName").asString() + "](user:" + user.path("id").asLong() + ")";
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    private JsonNode newestNote(TestSession s) {
        return s.get("/api/projects/" + p + "/notifications").json().path("items").get(0);
    }

    // ---- the anchor at the boundary

    @Test
    void theAnchorIsCheckedAtTheBoundaryAndARefusedOneLeavesNoThread() {
        TestSession ba = user(Role.BA, bizCode);
        long screen = item(ItemType.SCREEN);
        var extra = range(START, END, "주문일자");
        extra.put("color", "yellow");
        var noKind = range(START, END, "주문일자");
        noKind.remove("kind");
        var wrongKind = range(START, END, "주문일자");
        wrongKind.put("kind", "cell");
        List<Object> refused = List.of(
                wrongKind, noKind, extra, "range", List.of(START, END),
                range("주문일자", END, "주문일자"),        // not base64
                range(START, "AQL", "주문일자"),            // not whole base64 quads
                range("", END, "주문일자"),
                range(START, "A".repeat(260), "주문일자"),  // longer than 256
                range(START, null, "주문일자"),
                range(START, END, ""),
                range(START, END, "   "),
                range(START, END, "가".repeat(201)),
                range(START, END, null));
        for (Object anchor : refused) {
            TestResponse r = ba.post("/api/items/" + screen + "/comments", thread(null, "이 문장", anchor));
            assertThat(r.status()).as(String.valueOf(anchor)).isEqualTo(400);
            assertThat(r.json().path("code").asString()).as(String.valueOf(anchor)).isEqualTo("INVALID_ANCHOR");
        }
        TestResponse both = ba.post("/api/items/" + screen + "/comments", thread("name", "이 문장", range(START, END, "주문일자")));
        assertThat(both.status()).isEqualTo(400);
        assertThat(both.json().path("code").asString()).isEqualTo("INVALID_ANCHOR");

        long req = item(ItemType.BA_REQ);
        TestResponse noDocument = ba.post("/api/items/" + req + "/comments", thread(null, "이 문장", range(START, END, "주문일자")));
        assertThat(noDocument.status()).as("a type without a document").isEqualTo(400);
        assertThat(noDocument.json().path("code").asString()).isEqualTo("INVALID_ANCHOR");

        assertThat(ba.get("/api/items/" + screen + "/comments").json().size()).isZero();
        assertThat(ba.get("/api/items/" + req + "/comments").json().size()).isZero();

        JsonNode longest = made(ba, screen, "이 문장", range(START, "A".repeat(256), "가".repeat(200)));
        assertThat(longest.path("anchor").path("quote").asString()).hasSize(200);
        long process = item(ItemType.PROCESS);
        assertThat(made(ba, process, "프로세스명세서에도", range(START, END, "처리 순서")).path("anchor").path("kind").asString()).isEqualTo("range");
    }

    // ---- the thread's life

    @Test
    void aRangeThreadIsMadeListedRepliedToResolvedAndReopenedAndCountsUnderTheDocument() {
        TestSession ba = user(Role.BA, bizCode);
        long screen = item(ItemType.SCREEN);
        JsonNode t = made(ba, screen, "이 문장의 주문일자 기준이 궁금합니다", range(START, END, "주문일자는 영업일 기준으로"));
        long id = t.path("id").asLong();
        assertThat(t.path("field").isNull()).isTrue();
        assertThat(t.path("anchor").path("kind").asString()).isEqualTo("range");
        assertThat(t.path("anchor").path("start").asString()).isEqualTo(START);
        assertThat(t.path("anchor").path("end").asString()).isEqualTo(END);
        assertThat(t.path("anchor").path("quote").asString()).isEqualTo("주문일자는 영업일 기준으로");

        made(ba, screen, "화면 전체 의견", null);
        JsonNode listed = ba.get("/api/items/" + screen + "/comments").json();
        assertThat(listed.size()).isEqualTo(2);
        assertThat(listed.get(0).path("anchor").path("quote").asString()).isEqualTo("주문일자는 영업일 기준으로");
        assertThat(listed.get(1).path("anchor").isNull()).as("a row thread has no anchor").isTrue();

        JsonNode c = counts(ba, screen);
        assertThat(c.path("_doc").asInt()).isEqualTo(1);
        assertThat(c.path("_row").asInt()).isEqualTo(1);
        assertThat(c.size()).isEqualTo(2);
        assertThat(ba.get("/api/items/" + screen + "/comment-counts").json().path("_doc").asInt()).isEqualTo(1);

        TestResponse reply = ba.post("/api/threads/" + id + "/comments", Map.of("body", "영업일 기준입니다"));
        assertThat(reply.status()).isEqualTo(200);
        assertThat(ba.get("/api/items/" + screen + "/comments").json().get(0).path("comments").size()).isEqualTo(2);

        assertThat(ba.post("/api/threads/" + id + "/resolve", Map.of()).status()).isEqualTo(200);
        assertThat(counts(ba, screen).has("_doc")).isFalse();
        JsonNode resolved = ba.get("/api/projects/" + p + "/threads?type=SCREEN&state=resolved").json();
        assertThat(resolved.size()).isEqualTo(1);
        assertThat(resolved.get(0).path("anchor").path("quote").asString()).as("the 댓글 panel shows the quote").isEqualTo("주문일자는 영업일 기준으로");

        assertThat(ba.post("/api/threads/" + id + "/reopen", Map.of()).status()).isEqualTo(200);
        assertThat(counts(ba, screen).path("_doc").asInt()).isEqualTo(1);
        JsonNode open = ba.get("/api/projects/" + p + "/threads?type=SCREEN&state=open").json();
        assertThat(open.findValuesAsString("quote")).contains("주문일자는 영업일 기준으로");
    }

    // ---- notes

    @Test
    void anAtInARangeCommentTellsThePersonAndItsNotesOpenTheDocumentOnThatThread() {
        TestSession ba1 = user(Role.BA, bizCode);
        TestSession ba2 = user(Role.BA, bizCode);
        JsonNode one = me(ba1);
        JsonNode two = me(ba2);
        long screen = item(ItemType.SCREEN);
        drain();

        long id = made(ba1, screen, "확인 부탁드립니다 " + mention(two), range(START, END, "주문일자")).path("id").asLong();
        drain();
        JsonNode note = newestNote(ba2);
        assertThat(note.path("kind").asString()).isEqualTo("MENTION");
        assertThat(note.path("item").path("id").asLong()).isEqualTo(screen);
        assertThat(note.path("summary").asString()).isEqualTo(one.path("displayName").asString() + "님이 언급했습니다: 확인 부탁드립니다 @" + two.path("displayName").asString());
        assertThat(note.path("opens").asString()).isEqualTo("document");
        assertThat(note.path("thread").asLong()).isEqualTo(id);

        assertThat(ba2.post("/api/threads/" + id + "/comments", Map.of("body", "보았습니다")).status()).isEqualTo(200);
        drain();
        JsonNode reply = newestNote(ba1);
        assertThat(reply.path("kind").asString()).isEqualTo("REPLY");
        assertThat(reply.path("opens").asString()).isEqualTo("document");
        assertThat(reply.path("thread").asLong()).isEqualTo(id);

        long row = made(ba1, screen, "화면 전체 " + mention(two), null).path("id").asLong();
        drain();
        JsonNode rowNote = newestNote(ba2);
        assertThat(rowNote.path("opens").asString()).as("a row thread's note still opens 댓글").isEqualTo("comments");
        assertThat(rowNote.path("thread").asLong()).isEqualTo(row);
    }

    // ---- moving the anchor

    private TestWs screens(TestSession s) {
        TestWs ws = s.ws();
        sockets.add(ws);
        ws.send(Map.of("t", "hello", "build", "dev"));
        ws.poll("hello", WAIT);
        var sub = new LinkedHashMap<String, Object>();
        sub.put("t", "sub");
        sub.put("project", p);
        sub.put("type", "SCREEN");
        sub.put("parent", null);
        ws.send(sub);
        ws.send(Map.of("t", "ping"));
        ws.poll("pong", WAIT);
        return ws;
    }

    private static Map<String, Object> move(Object from, Object to) {
        var m = new HashMap<String, Object>();
        m.put("from", from);
        m.put("to", to);
        return m;
    }

    private long rows(String sql, long id) {
        return jdbc.sql(sql).param(id).query(Long.class).single();
    }

    @Test
    void whoMayRewriteTheDocumentMovesAThreadsAnchorAndTheItemsListsHearIt() {
        TestSession author = user(Role.BA, bizCode);
        TestSession other = user(Role.BA, bizCode);
        long screen = item(ItemType.SCREEN);
        long id = made(author, screen, "이 문장 " + mention(me(other)), range(START, END, "주문일자는 영업일 기준으로")).path("id").asLong();
        drain();
        long otherId = me(other).path("id").asLong();
        long notes = rows("select count(*) from notification where item_id = ?", screen);
        long history = rows("select count(*) from item_history where item_id = ?", screen);
        long queued = rows("select count(*) from change_queue where actor_id = ?", otherId);
        TestWs ws = screens(author);

        TestResponse r = other.put("/api/threads/" + id + "/anchor",
                move(range(START, END, "주문일자는 영업일 기준으로"), range(START2, END2, "주문일자는 영업일 기준으로")));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        assertThat(r.json().path("anchor").path("start").asString()).isEqualTo(START2);
        JsonNode listed = author.get("/api/items/" + screen + "/comments").json().get(0).path("anchor");
        assertThat(listed.path("kind").asString()).isEqualTo("range");
        assertThat(listed.path("start").asString()).isEqualTo(START2);
        assertThat(listed.path("end").asString()).isEqualTo(END2);
        assertThat(listed.path("quote").asString()).isEqualTo("주문일자는 영업일 기준으로");
        JsonNode m = ws.poll("comments", WAIT);
        assertThat(m.path("item").asLong()).isEqualTo(screen);
        assertThat(m.path("counts").path("_doc").asInt()).isEqualTo(1);

        drain();
        assertThat(rows("select count(*) from notification where item_id = ?", screen)).as("no note").isEqualTo(notes);
        assertThat(rows("select count(*) from item_history where item_id = ?", screen)).as("no history").isEqualTo(history);
        assertThat(rows("select count(*) from change_queue where actor_id = ?", otherId)).as("no change queued").isEqualTo(queued);

        TestResponse again = admin().put("/api/threads/" + id + "/anchor",
                move(range(START, END, "주문일자는 영업일 기준으로"), range(START2, END2, "주문일자는 영업일 기준으로")));
        assertThat(again.status()).as("a move already made converges").isEqualTo(200);
        assertThat(ws.pollOrNull("comments", Duration.ofMillis(500))).as("and changes nothing").isNull();
        TestResponse back = admin().put("/api/threads/" + id + "/anchor",
                move(range(START2, END2, "주문일자는 영업일 기준으로"), range(START, END, "주문일자는 영업일 기준으로")));
        assertThat(back.status()).as("ADMIN").isEqualTo(200);
    }

    @Test
    void onlyWhoMayRewriteTheDocumentMovesAnAnchorNotItsAuthorAsSuch() {
        TestSession business = user(Role.BUSINESS, bizCode);
        long screen = item(ItemType.SCREEN);
        long id = made(business, screen, "현업 의견", range(START, END, "주문일자")).path("id").asLong();
        var body = move(range(START, END, "주문일자"), range(START2, END2, "주문일자"));
        for (TestSession s : List.of(user(Role.BUSINESS, "Z" + bizCode), user(Role.VIEWER), user(Role.BA, "X" + bizCode), user(Role.DEV, "Y" + bizCode))) {
            TestResponse r = s.put("/api/threads/" + id + "/anchor", body);
            assertThat(r.status()).isEqualTo(403);
        }
        assertThat(business.get("/api/items/" + screen + "/comments").json().get(0).path("anchor").path("start").asString()).isEqualTo(START);
        assertThat(business.put("/api/threads/" + id + "/anchor", body).status()).as("현업 of the 업무 writes its 화면").isEqualTo(200);
    }

    @Test
    void aMoveIsCheckedAtTheBoundaryAndAStaleOneChangesNothing() {
        TestSession ba = user(Role.BA, bizCode);
        long screen = item(ItemType.SCREEN);
        long id = made(ba, screen, "이 문장", range(START, END, "주문일자")).path("id").asLong();
        var from = range(START, END, "주문일자");
        var extra = range(START2, END2, "주문일자");
        extra.put("color", "yellow");
        List<Map<String, Object>> refused = new ArrayList<>(List.of(
                move(from, range(START2, END2, "출고일자")),   // the quote never changes
                move(from, range("주문일자", END2, "주문일자")),
                move(from, range(START2, null, "주문일자")),
                move(from, extra),
                move(range(START, "AQL", "주문일자"), range(START2, END2, "주문일자"))));
        refused.add(move(from, null));
        refused.add(move(null, range(START2, END2, "주문일자")));
        for (var body : refused) {
            TestResponse r = ba.put("/api/threads/" + id + "/anchor", body);
            assertThat(r.status()).as(String.valueOf(body)).isEqualTo(400);
            assertThat(r.json().path("code").asString()).as(String.valueOf(body)).isEqualTo("INVALID_ANCHOR");
        }
        long row = made(ba, screen, "화면 전체", null).path("id").asLong();
        TestResponse onRow = ba.put("/api/threads/" + row + "/anchor", move(from, range(START2, END2, "주문일자")));
        assertThat(onRow.status()).as("a row thread has no anchor to move").isEqualTo(400);
        assertThat(ba.put("/api/threads/999999999/anchor", move(from, range(START2, END2, "주문일자"))).status()).isEqualTo(404);

        TestResponse stale = ba.put("/api/threads/" + id + "/anchor", move(range(START2, END, "주문일자"), range(START2, END2, "주문일자")));
        assertThat(stale.status()).isEqualTo(409);
        assertThat(stale.json().path("code").asString()).isEqualTo("STALE_ANCHOR");
        JsonNode kept = ba.get("/api/items/" + screen + "/comments").json().get(0).path("anchor");
        assertThat(kept.path("start").asString()).isEqualTo(START);
        assertThat(kept.path("end").asString()).isEqualTo(END);
        assertThat(stale.json().path("anchor")).as("the refusal carries the anchor the server has").isEqualTo(kept);
    }

    @Test
    void twoSidesMovingOneThreadAtOnceConvergeOnOneWrite() throws Exception {
        TestSession one = user(Role.BA, bizCode);
        TestSession two = user(Role.BA, bizCode);
        long screen = item(ItemType.SCREEN);
        long id = made(one, screen, "이 문장", range(START, END, "주문일자")).path("id").asLong();
        TestWs ws = screens(one);
        var from = range(START, END, "주문일자");
        var a = java.util.concurrent.CompletableFuture.supplyAsync(() -> one.put("/api/threads/" + id + "/anchor", move(from, range(START2, END2, "주문일자"))));
        var b = java.util.concurrent.CompletableFuture.supplyAsync(() -> two.put("/api/threads/" + id + "/anchor", move(from, range(END2, START2, "주문일자"))));
        List<Integer> statuses = new ArrayList<>(List.of(a.get().status(), b.get().status()));
        statuses.sort(null);
        assertThat(statuses).isEqualTo(List.of(200, 409));
        JsonNode stored = one.get("/api/items/" + screen + "/comments").json().get(0).path("anchor");
        String winner = a.get().status() == 200 ? START2 : END2;
        assertThat(stored.path("start").asString()).isEqualTo(winner);
        assertThat(ws.poll("comments", WAIT).path("item").asLong()).isEqualTo(screen);
        assertThat(ws.pollOrNull("comments", Duration.ofMillis(500))).as("one write, one message").isNull();
    }
}
