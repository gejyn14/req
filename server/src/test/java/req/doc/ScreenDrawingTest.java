package req.doc;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.doc.YProtocol.Ack;
import req.doc.YProtocol.Compact;
import req.doc.YProtocol.CompactRequest;
import req.doc.YProtocol.Compacted;
import req.doc.YProtocol.Message;
import req.doc.YProtocol.PermissionDenied;
import req.doc.YProtocol.Readable;
import req.doc.YProtocol.ReadableRequest;
import req.doc.YProtocol.SyncStep2;
import req.doc.YProtocol.Synced;
import req.doc.YProtocol.Update;
import req.item.Batch;
import req.item.BatchResult;
import req.item.FieldEdit;
import req.item.ItemDto;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.support.IntegrationTest;
import req.support.TestDocWs;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * A 화면's drawing (P4b) is kept in its document's Y.Doc, so it is stored, refused, compacted and versioned as the
 * document is: these use bytes real Yjs and TipTap made (src/test/resources/doc/drawing.json, web
 * drawingFixtures.test.ts), where client 1 is the 문서 tab and client 2 the 그림 tab. A widget's row is made through the
 * list's batch path.
 */
class ScreenDrawingTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(5);
    private static final long DRAWING_TAB = 2;
    private static JsonNode fx;

    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Autowired DocRooms rooms;
    @Value("${req.doc.readable-idle}") Duration readableIdle;

    private final List<TestDocWs> sockets = new ArrayList<>();
    private long p;
    private String biz;
    private long bizId;

    @BeforeAll
    static void fixtures() throws Exception {
        fx = JsonMapper.shared().readTree(Files.readString(Path.of("src/test/resources/doc/drawing.json")));
    }

    @BeforeEach
    void setUp() {
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        biz = "D" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))""")
                .param(p).param(biz).param(biz).param(p).update();
        bizId = jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(biz).query(Long.class).single();
    }

    @AfterEach
    void closeSockets() {
        sockets.forEach(TestDocWs::close);
    }

    private static byte[] bytes(String key) {
        return Base64.getDecoder().decode(fx.path(key).asString());
    }

    private UserPrincipal principal(TestSession s) {
        return directory.principal(s.get("/api/auth/me").json().path("id").asLong());
    }

    private long screen(UserPrincipal by) {
        Map<String, Object> values = new HashMap<>();
        values.put("name", "주문 등록 화면");
        values.put("biz", bizId);
        BatchResult r = items.apply(by, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private TestDocWs open(TestSession s, long item) {
        TestDocWs ws = s.docWs(item);
        sockets.add(ws);
        return ws;
    }

    private long write(TestDocWs ws, byte[] update) {
        ws.send(YProtocol.update(update));
        return ws.poll(Ack.class, WAIT).seq();
    }

    private long storedCount(long item) {
        return jdbc.sql("select count(*) from doc_update where item_id = ?").param(item).query(Long.class).single();
    }

    /** Everything a joiner is sent before SYNCED, read as Yjs content. */
    private static Coverage joined(TestDocWs ws) {
        Coverage all = new Coverage();
        for (Message m : ws.until(Synced.class, WAIT)) {
            if (m instanceof Update(byte[] u)) all.add(YUpdate.read(u));
            if (m instanceof SyncStep2(byte[] u)) all.add(YUpdate.read(u));
        }
        return all;
    }

    private static List<List<Long>> drawingTabDeletes(Coverage c) {
        Ranges r = c.deletes().get(DRAWING_TAB);
        return r == null ? List.of() : r.pairs().stream().map(x -> List.of(x[0], x[1])).toList();
    }

    @Test
    void theDrawingIsStoredOnceOnRetryRefusedWithoutRightsAndOutlivesCompactionAndARestoredVersion() {
        TestSession ba = user(Role.BA, biz);
        long item = screen(principal(ba));
        TestDocWs a = open(ba, item);
        TestDocWs viewer = open(user(Role.VIEWER), item);
        TestDocWs otherBiz = open(user(Role.BA, biz + "X"), item);
        a.poll(Synced.class, WAIT);
        viewer.poll(Synced.class, WAIT);
        otherBiz.poll(Synced.class, WAIT);

        assertThat(write(a, bytes("text"))).isEqualTo(1);
        assertThat(write(a, bytes("drawing"))).isEqualTo(2);
        assertThat(write(a, bytes("drawing"))).as("a retried drawing change is stored once").isEqualTo(2);
        assertThat(write(a, bytes("move"))).isEqualTo(3);
        assertThat(storedCount(item)).isEqualTo(3);

        for (TestDocWs reader : List.of(viewer, otherBiz)) {
            reader.send(YProtocol.update(bytes("text2")));
            assertThat(reader.poll(PermissionDenied.class, WAIT).reason()).isEqualTo(DocRooms.READ_ONLY);
        }
        assertThat(storedCount(item)).as("a reader's drawing change is refused").isEqualTo(3);
        assertThat(write(a, bytes("text2"))).isEqualTo(4);

        assertThat(rooms.compactNow(item)).isTrue();
        assertThat(a.poll(CompactRequest.class, WAIT).seq()).isEqualTo(4);
        a.send(YProtocol.compact(new Compact(4, bytes("snapshot"), bytes("stateVector"))));
        assertThat(a.poll(Compacted.class, WAIT).kept()).isTrue();
        long version = ba.get("/api/items/" + item + "/document/versions").json().get(0).path("id").asLong();
        Coverage kept = YUpdate.read(ba.get("/api/items/" + item + "/document/versions/" + version, Map.of()).body());
        assertThat(kept.covers(YUpdate.read(bytes("drawing"))) && kept.covers(YUpdate.read(bytes("move"))))
                .as("the version holds the drawing").isTrue();

        // 이 버전으로 되돌리기 on the 문서 tab sets the text only: it takes nothing the drawing holds
        assertThat(YUpdate.read(bytes("restore")).deletes().get(DRAWING_TAB)).isNull();
        assertThat(write(a, bytes("restore"))).isEqualTo(5);

        Coverage now = joined(open(user(Role.VIEWER), item));
        assertThat(now.covers(YUpdate.read(bytes("drawing")))).as("every part of the drawing reaches a joiner").isTrue();
        assertThat(now.covers(YUpdate.read(bytes("move")))).isTrue();
        assertThat(drawingTabDeletes(now)).as("only what the move replaced is gone")
                .isEqualTo(drawingTabDeletes(YUpdate.read(bytes("move"))));
    }

    @Test
    void aRowMadeFromTheDrawingEqualsOneMadeFromTheList() {
        TestSession ba = user(Role.BA, biz);
        UserPrincipal me = principal(ba);
        long item = screen(me);

        // the drawing: one create under the 화면 with the widget's name and 입출력
        BatchResult drawn = items.apply(me, p, new Batch(List.of(new NewItem(ItemType.SCREEN_IO, item, null,
                Map.of("name", "입력칸 1", "fields.io", "입력"))), List.of(), List.of(), List.of(), List.of()));
        assertThat(drawn.rejected()).isEmpty();
        // the list: 행 추가 under the 화면, then the name and 입출력 typed into its cells
        BatchResult added = items.apply(me, p, new Batch(List.of(new NewItem(ItemType.SCREEN_IO, item, drawn.createdIds().getFirst(), Map.of())),
                List.of(), List.of(), List.of(), List.of()));
        long listed = added.createdIds().getFirst();
        BatchResult typed = items.apply(me, p, new Batch(List.of(), List.of(new FieldEdit(listed, "name", "입력칸 1"), new FieldEdit(listed, "fields.io", "입력")),
                List.of(), List.of(), List.of()));
        assertThat(added.rejected()).isEmpty();
        assertThat(typed.rejected()).isEmpty();

        ItemDto a = items.get(drawn.createdIds().getFirst());
        ItemDto b = items.get(listed);
        assertThat(List.of(a.type(), a.parentId(), a.bizId(), a.name(), a.fields(), a.origin(), String.valueOf(a.status()), a.createdBy()))
                .isEqualTo(List.of(b.type(), b.parentId(), b.bizId(), b.name(), b.fields(), b.origin(), String.valueOf(b.status()), b.createdBy()));
        assertThat(a.bizId()).as("it takes the 화면's 업무").isEqualTo(bizId);
        assertThat(a.code()).startsWith(b.code().replaceAll("\\d+$", ""));

        JsonNode rows = ba.get("/api/projects/" + p + "/items?type=SCREEN_IO&parent=" + item).json().path("items");
        assertThat(rows.findValuesAsString("name")).containsExactly("입력칸 1", "입력칸 1");
        assertThat(ba.get("/api/items/" + a.id() + "/history").json().findValuesAsString("op")).contains("CREATE");

        BatchResult refused = items.apply(principal(user(Role.VIEWER)), p, new Batch(List.of(new NewItem(ItemType.SCREEN_IO, item, null,
                Map.of("name", "입력칸 2", "fields.io", "입력"))), List.of(), List.of(), List.of(), List.of()));
        assertThat(refused.createdIds()).containsOnlyNulls();
        assertThat(refused.rejected()).isNotEmpty();
    }

    /** A readable copy as web/src/doc/readable.ts builds it from the Y.Doc: the text, then the drawing block. */
    private static String copyOf(String text) {
        return "{\"doc\":{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"" + text
                + "\"}]},{\"type\":\"screenDrawing\"}]},\"markdown\":\"" + text + "\\n\"}";
    }

    /** That copy with the drawing readable.ts reads from the Y.Doc beside it. */
    private static String withDrawing(String copy, String drawing) {
        return copy.substring(0, copy.length() - 1) + ",\"drawing\":" + drawing + "}";
    }

    private String storedDrawing(long item) {
        return jdbc.sql("select drawing::text from doc where item_id = ?").param(item).query(String.class).list().getFirst();
    }

    /**
     * B1: a 기준선 tells a changed drawing by the copy's. A copy kept before copies carried it is asked for again when its
     * document is next opened, as one kept before markdown is; one that carries it is not.
     */
    @Test
    void theCopyKeepsItsDrawingAndADocumentWhoseCopyHasNoneIsAskedForOneWhenOpened() {
        TestSession ba1 = user(Role.BA, biz);
        UserPrincipal by = principal(ba1);
        String drawn = "[{\"id\":5,\"kind\":\"button\",\"x\":10,\"y\":20,\"w\":96,\"h\":32,\"z\":1,\"text\":\"조회\",\"picture\":null}]";
        long old = screen(by);
        long current = screen(by);
        for (long item : List.of(old, current)) {
            jdbc.sql("insert into doc (item_id, readable, text, markdown, readable_seq) values (?, ?::jsonb, '첫 판', '첫 판\n', 1)").param(item)
                    .param("{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"첫 판\"}]}]}").update();
            jdbc.sql("insert into doc_update (item_id, seq, data, user_id, at) values (?, 1, ?, ?, now())").param(item).param(bytes("text"))
                    .param(by.id()).update();
        }
        jdbc.sql("update doc set drawing = ?::jsonb where item_id = ?").param(drawn).param(current).update();

        TestDocWs asked = open(ba1, old);
        asked.poll(Synced.class, WAIT);
        assertThat(asked.poll(ReadableRequest.class, readableIdle.plusSeconds(1)).seq()).isEqualTo(1);
        asked.send(YProtocol.readable(new Readable(1, withDrawing(copyOf("첫 판"), drawn))));
        write(asked, bytes("move")); // the socket's messages go in order: the copy before it is done
        assertThat(JsonMapper.shared().readTree(storedDrawing(old))).isEqualTo(JsonMapper.shared().readTree(drawn));

        TestDocWs notAsked = open(ba1, current);
        notAsked.poll(Synced.class, WAIT);
        assertThat(notAsked.pollOrNull(ReadableRequest.class, readableIdle.plusMillis(500))).isNull();

        asked.send(YProtocol.readable(new Readable(2, copyOf("첫 판"))));
        write(asked, bytes("text2"));
        assertThat(storedDrawing(old)).as("a copy that carries none leaves it unknown").isNull();
    }

    /** The copy of a document nobody has written in: the empty paragraph an editor shows. */
    private static final String BLANK = "{\"doc\":{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]},\"markdown\":\"\"}";

    private JsonNode search(TestSession s, String q) {
        long deadline = System.nanoTime() + WAIT.toNanos();
        JsonNode hits;
        do {
            hits = s.get("/api/projects/" + p + "/documents/search?q=" + URLEncoder.encode(q, StandardCharsets.UTF_8)).json();
        } while (hits.isEmpty() && System.nanoTime() < deadline);
        return hits;
    }

    private List<JsonNode> documentRows(TestSession s, long item) {
        List<JsonNode> out = new ArrayList<>();
        for (JsonNode h : s.get("/api/items/" + item + "/history").json()) if ("document".equals(h.path("field").asString())) out.add(h);
        return out;
    }

    @Test
    void theDrawingTabThatWroteLastIsAskedForTheReadableCopyAndTheWordsTypedInTheDocumentReachSearchInTime() {
        TestSession ba1 = user(Role.BA, biz);
        TestSession ba2 = user(Role.BA, biz);
        long item = screen(principal(ba1));
        TestDocWs document = open(ba1, item);
        TestDocWs drawing = open(ba2, item);
        document.poll(Synced.class, WAIT);
        drawing.poll(Synced.class, WAIT);
        assertThat(write(document, bytes("text"))).isEqualTo(1);
        assertThat(write(drawing, bytes("drawing"))).isEqualTo(2);
        long wroteLast = System.nanoTime();

        Duration bound = readableIdle.plusSeconds(1);
        assertThat(drawing.poll(ReadableRequest.class, bound).seq()).as("the 그림 member wrote last: it is asked").isEqualTo(2);
        assertThat(document.pollOrNull(ReadableRequest.class, Duration.ofMillis(100))).as("one member is asked").isNull();
        String word = "첫판" + UUID.randomUUID().toString().substring(0, 6);
        drawing.send(YProtocol.readable(new Readable(2, copyOf("첫 판 " + word))));
        JsonNode hits = search(ba1, word);
        Duration took = Duration.ofNanos(System.nanoTime() - wroteLast);
        assertThat(hits).hasSize(1);
        assertThat(hits.get(0).path("item").path("id").asLong()).isEqualTo(item);
        assertThat(took).as("found within readable-idle plus one second of the last write").isLessThanOrEqualTo(bound);

        List<JsonNode> rows = documentRows(ba1, item);
        assertThat(rows).hasSize(1);
        assertThat(rows.getFirst().path("newValue").path("people")).extracting(JsonNode::asLong)
                .as("the people who wrote it, the 문서 writer among them").contains(principal(ba1).id(), principal(ba2).id());
    }

    @Test
    void whenTheDrawingTabLeavesBeforeAnsweringTheDocumentTabIsAskedAtOnce() {
        TestSession ba1 = user(Role.BA, biz);
        long item = screen(principal(ba1));
        TestDocWs document = open(ba1, item);
        TestDocWs drawing = open(user(Role.BA, biz), item);
        document.poll(Synced.class, WAIT);
        drawing.poll(Synced.class, WAIT);
        write(document, bytes("text"));
        write(drawing, bytes("drawing"));
        assertThat(drawing.poll(ReadableRequest.class, readableIdle.plusSeconds(1)).seq()).isEqualTo(2);

        drawing.drop();
        assertThat(document.poll(ReadableRequest.class, Duration.ofSeconds(2)).seq()).as("asked with no new change").isEqualTo(2);
        String word = "남은쪽" + UUID.randomUUID().toString().substring(0, 6);
        document.send(YProtocol.readable(new Readable(2, copyOf(word))));
        assertThat(search(ba1, word)).hasSize(1);
    }

    @Test
    void aDrawnScreensFirstCopyOfABlankDocumentAddsNoHistoryRow() {
        TestSession ba1 = user(Role.BA, biz);
        long item = screen(principal(ba1));
        TestDocWs drawing = open(ba1, item);
        drawing.poll(Synced.class, WAIT);
        write(drawing, bytes("drawing"));
        assertThat(drawing.poll(ReadableRequest.class, readableIdle.plusSeconds(1)).seq()).isEqualTo(1);
        drawing.send(YProtocol.readable(new Readable(1, BLANK)));
        write(drawing, bytes("move")); // the socket's messages go in order: the copy before it is done
        assertThat(jdbc.sql("select readable_seq from doc where item_id = ?").param(item).query(Long.class).single()).isEqualTo(1);
        assertThat(documentRows(ba1, item)).as("drawing alone wrote nothing in the document").isEmpty();

        assertThat(drawing.poll(ReadableRequest.class, readableIdle.plusSeconds(1)).seq()).isEqualTo(2);
        String word = "처음글" + UUID.randomUUID().toString().substring(0, 6);
        drawing.send(YProtocol.readable(new Readable(2, copyOf(word))));
        assertThat(search(ba1, word)).hasSize(1);
        assertThat(documentRows(ba1, item)).as("the first words do").hasSize(1);
    }
}
