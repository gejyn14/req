package req.doc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.zaxxer.hikari.HikariDataSource;
import java.net.URLEncoder;
import java.net.http.WebSocketHandshakeException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.concurrent.locks.LockSupport;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletionException;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import req.ReqApplication;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.change.LaneHandler;
import req.change.RecordingLanes;
import req.doc.YProtocol.Ack;
import req.doc.YProtocol.Awareness;
import req.doc.YProtocol.AwarenessEntry;
import req.doc.YProtocol.Compact;
import req.doc.YProtocol.CompactRequest;
import req.doc.YProtocol.Compacted;
import req.doc.YProtocol.Message;
import req.doc.YProtocol.PermissionDenied;
import req.doc.YProtocol.Readable;
import req.doc.YProtocol.ReadableRequest;
import req.doc.YProtocol.SyncStep1;
import req.doc.YProtocol.SyncStep2;
import req.doc.YProtocol.Synced;
import req.doc.YProtocol.Update;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.support.IntegrationTest;
import req.support.TempStorage;
import req.support.TestDocWs;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * /ws/doc/{itemId} against the bytes real Yjs made (src/test/resources/doc/yjs.json, "compaction"): who may join and
 * write, the stored order, what a joiner gets, a restart, compaction, versions, the readable copy and awareness.
 */
class DocSocketTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(5);
    private static JsonNode compaction;

    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Autowired DocRooms rooms;
    @Autowired DataSource dataSource;
    @Autowired List<LaneHandler> lanes;
    @Autowired ApplicationContext context;

    private final List<TestDocWs> sockets = new ArrayList<>();
    private UserPrincipal admin;
    private long p;
    private String biz;
    private long bizId;

    @BeforeAll
    static void fixtures() throws Exception {
        compaction = YUpdateTest.fixture().path("compaction");
    }

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        biz = "Y" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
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

    // ---- helpers

    private long create(ItemType type) {
        Map<String, Object> values = new HashMap<>();
        values.put("name", "문서 대상");
        values.put("biz", bizId);
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private long screen() {
        return create(ItemType.SCREEN);
    }

    private TestSession writer() {
        return user(Role.BA, biz);
    }

    private TestDocWs open(TestSession s, long item) {
        TestDocWs ws = s.docWs(item);
        sockets.add(ws);
        return ws;
    }

    private static long idOf(TestSession s) {
        return s.get("/api/auth/me").json().path("id").asLong();
    }

    private static byte[] log(int i) {
        return YUpdateTest.bytes(compaction.path("log").get(i));
    }

    private static byte[] fx(String key) {
        return YUpdateTest.bytes(compaction.path(key));
    }

    private long write(TestDocWs ws, byte[] update) {
        ws.send(YProtocol.update(update));
        return ws.poll(Ack.class, WAIT).seq();
    }

    private List<byte[]> stored(long item) {
        return jdbc.sql("select data from doc_update where item_id = ? order by seq").param(item).query((rs, n) -> rs.getBytes(1)).list();
    }

    private static List<byte[]> updatesIn(List<Message> messages) {
        List<byte[]> out = new ArrayList<>();
        for (Message m : messages) {
            if (m instanceof Update(byte[] u)) out.add(u);
            if (m instanceof SyncStep2(byte[] u)) out.add(u);
        }
        return out;
    }

    // ---- tests

    @Test
    void aWritersUpdateIsStoredInOrderThenRelayedAndAcknowledged() {
        long item = screen();
        TestDocWs a = open(writer(), item);
        TestDocWs viewer = open(user(Role.VIEWER), item);
        assertThat(a.poll(Synced.class, WAIT)).isEqualTo(new Synced(0, true));
        assertThat(viewer.poll(Synced.class, WAIT)).isEqualTo(new Synced(0, false));

        for (int i = 0; i < 5; i++) assertThat(write(a, log(i))).isEqualTo(i + 1);

        List<byte[]> relayed = new ArrayList<>();
        for (int i = 0; i < 5; i++) relayed.add(viewer.poll(Update.class, WAIT).update());
        for (int i = 0; i < 5; i++) {
            assertThat(relayed.get(i)).isEqualTo(log(i));
            assertThat(stored(item).get(i)).isEqualTo(log(i));
        }
        assertThat(a.pollOrNull(Update.class, Duration.ofMillis(200))).as("the sender is not sent its own update").isNull();
    }

    @Test
    void aReaderGetsUpdatesButItsOwnAreRefused() {
        long item = screen();
        TestDocWs a = open(writer(), item);
        TestDocWs viewer = open(user(Role.VIEWER), item);
        TestDocWs otherBiz = open(user(Role.BA, biz + "X"), item);
        a.poll(Synced.class, WAIT);
        assertThat(viewer.poll(Synced.class, WAIT).canWrite()).isFalse();
        assertThat(otherBiz.poll(Synced.class, WAIT).canWrite()).isFalse();

        viewer.send(YProtocol.update(log(0)));
        otherBiz.send(YProtocol.update(log(0)));
        assertThat(viewer.poll(PermissionDenied.class, WAIT).reason()).isEqualTo(DocRooms.READ_ONLY);
        assertThat(otherBiz.poll(PermissionDenied.class, WAIT).reason()).isEqualTo(DocRooms.READ_ONLY);
        assertThat(stored(item)).isEmpty();
        assertThat(a.pollOrNull(Update.class, Duration.ofMillis(300))).isNull();

        write(a, log(0));
        assertThat(viewer.poll(Update.class, WAIT).update()).isEqualTo(log(0));
        assertThat(viewer.isClosed()).isFalse();
    }

    @Test
    void aJoinerGetsTheStoredStateThenTheServersStateVectorThenSynced() {
        long item = screen();
        TestDocWs a = open(writer(), item);
        a.poll(Synced.class, WAIT);
        for (int i = 0; i < 5; i++) write(a, log(i));
        write(a, log(2)); // a duplicate is not stored again
        assertThat(stored(item)).hasSize(5);

        TestDocWs b = open(user(Role.VIEWER), item);
        List<Message> got = b.until(Synced.class, WAIT);
        List<byte[]> updates = updatesIn(got);
        assertThat(updates).hasSize(5);
        for (int i = 0; i < 5; i++) assertThat(updates.get(i)).isEqualTo(log(i));
        SyncStep1 sv = (SyncStep1) got.stream().filter(SyncStep1.class::isInstance).findFirst().orElseThrow();
        assertThat(YProtocol.stateVector(sv.stateVector())).isEqualTo(YProtocol.stateVector(fx("stateVector")));
        assertThat(got.getLast()).isEqualTo(new Synced(5, false));
    }

    @Test
    void theStoredStateOutlivesARestartOfTheServer() {
        long item = screen();
        TestSession s = writer();
        String login = s.get("/api/auth/me").json().path("login").asString();
        TestDocWs a = open(s, item);
        a.poll(Synced.class, WAIT);
        for (int i = 0; i < 4; i++) write(a, log(i));
        a.close();

        // The same database without the test's container bean: closing this context must not stop the container.
        HikariDataSource db = (HikariDataSource) dataSource;
        try (ConfigurableApplicationContext second = SpringApplication.run(ReqApplication.class, "--server.port=0",
                "--spring.datasource.url=" + db.getJdbcUrl(), "--spring.datasource.username=" + db.getUsername(),
                "--spring.datasource.password=" + db.getPassword(), "--spring.datasource.hikari.maximum-pool-size=2", "--" + NO_LANES, "--" + NO_THINNING, "--" + NO_RECORDING,
                "--req.storage.dir=" + TempStorage.dir())) {
            int port2 = second.getEnvironment().getRequiredProperty("local.server.port", Integer.class);
            TestSession again = new TestSession(port2, jsonMapper);
            assertThat(again.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
            TestDocWs b = open(again, item);
            List<Message> got = b.until(Synced.class, WAIT);
            List<byte[]> updates = updatesIn(got);
            assertThat(updates).hasSize(4);
            for (int i = 0; i < 4; i++) assertThat(updates.get(i)).isEqualTo(log(i));
            assertThat(got.getLast()).isEqualTo(new Synced(4, true));
            assertThat(write(b, log(4))).isEqualTo(5);
            b.close();
        }
        assertThat(stored(item)).hasSize(5);
        assertThat(jdbc.sql("select seq from doc_update where item_id = ? order by seq").param(item).query(Long.class).list())
                .containsExactly(1L, 2L, 3L, 4L, 5L);
    }

    @Test
    void compactionRefusesAStateThatDoesNotHoldTheLog() {
        long item = screen();
        TestDocWs a = open(writer(), item);
        TestDocWs other = open(writer(), item);
        a.poll(Synced.class, WAIT);
        other.poll(Synced.class, WAIT);
        for (int i = 0; i < 5; i++) write(a, log(i));

        // a state missing an insert, one missing only a delete, one whose state vector is not its own, the wrong number
        List<Compact> wrong = List.of(new Compact(5, fx("lacksInsert"), sv(fx("lacksInsert"))),
                new Compact(5, fx("lacksDelete"), fx("lacksDeleteStateVector")), new Compact(5, fx("snapshot"), sv(fx("lacksInsert"))),
                new Compact(5, fx("snapshot"), new byte[] {9, 9}));
        for (Compact c : wrong) {
            assertThat(rooms.compactNow(item)).isTrue();
            assertThat(a.poll(CompactRequest.class, WAIT).seq()).isEqualTo(5);
            a.send(YProtocol.compact(c));
            assertThat(a.poll(Compacted.class, WAIT)).isEqualTo(new Compacted(5, false));
        }
        assertThat(rooms.compactNow(item)).isTrue();
        a.poll(CompactRequest.class, WAIT);
        a.send(YProtocol.compact(new Compact(4, fx("snapshot"), fx("stateVector")))); // not the number asked
        assertThat(a.poll(Compacted.class, WAIT)).isEqualTo(new Compacted(4, false));
        other.send(YProtocol.compact(new Compact(5, fx("snapshot"), fx("stateVector")))); // not the one asked
        assertThat(other.poll(Compacted.class, WAIT)).isEqualTo(new Compacted(5, false));

        assertThat(jdbc.sql("select count(*) from doc_snapshot where item_id = ?").param(item).query(Long.class).single()).isZero();
        assertThat(stored(item)).hasSize(5);

        a.send(YProtocol.compact(new Compact(5, fx("snapshot"), fx("stateVector")))); // the one asked still may answer
        assertThat(a.poll(Compacted.class, WAIT)).isEqualTo(new Compacted(5, true));
        assertThat(jdbc.sql("select seq from doc_snapshot where item_id = ?").param(item).query(Long.class).list()).containsExactly(5L);
    }

    /** The encoded state vector of an update, as Y.encodeStateVector writes it. */
    private static byte[] sv(byte[] update) {
        byte[] m = YProtocol.syncStep1(YUpdate.read(update).stateVector());
        return ((SyncStep1) YProtocol.read(m)).stateVector();
    }

    @Test
    void eachSnapshotIsAVersionAndARestoreIsOneMoreUpdate() {
        long item = screen();
        TestSession sa = writer();
        TestSession sb = writer();
        TestDocWs a = open(sa, item);
        TestDocWs b = open(sb, item);
        a.poll(Synced.class, WAIT);
        b.poll(Synced.class, WAIT);
        write(a, log(0));
        write(b, log(1));
        write(a, log(2));
        write(b, log(3));
        write(b, log(4));

        assertThat(rooms.compactNow(item)).isTrue();
        assertThat(b.poll(CompactRequest.class, WAIT).seq()).as("whoever wrote last is asked").isEqualTo(5);
        b.send(YProtocol.compact(new Compact(5, fx("snapshot"), fx("stateVector"))));
        assertThat(b.poll(Compacted.class, WAIT).kept()).isTrue();

        JsonNode versions = sa.get("/api/items/" + item + "/document/versions").json();
        assertThat(versions).hasSize(1);
        assertThat(versions.get(0).path("seq").asLong()).isEqualTo(5);
        assertThat(versions.get(0).path("madeBy").path("id").asLong()).isEqualTo(idOf(sb));
        assertThat(versions.get(0).path("people").findValuesAsString("id")).containsExactly(String.valueOf(idOf(sa)), String.valueOf(idOf(sb)));
        long v1 = versions.get(0).path("id").asLong();
        assertThat(sa.get("/api/items/" + item + "/document/versions/" + v1, Map.of()).body()).isEqualTo(fx("snapshot"));
        assertThat(stored(item)).as("the updates the first snapshot holds stay until the next one").hasSize(5);

        // 이 버전으로 되돌리기 is a change like any other: one more update, nothing deleted
        assertThat(write(a, fx("next"))).isEqualTo(6);
        assertThat(sa.get("/api/items/" + item + "/document/versions").json()).hasSize(1);
        assertThat(stored(item)).hasSize(6);

        assertThat(rooms.compactNow(item)).isTrue();
        assertThat(a.poll(CompactRequest.class, WAIT).seq()).isEqualTo(6);
        a.send(YProtocol.compact(new Compact(6, fx("nextSnapshot"), fx("nextStateVector"))));
        assertThat(a.poll(Compacted.class, WAIT).kept()).isTrue();
        JsonNode both = sa.get("/api/items/" + item + "/document/versions").json();
        assertThat(both.findValuesAsString("seq")).containsExactly("6", "5");
        assertThat(sa.get("/api/items/" + item + "/document/versions/" + v1, Map.of()).body()).isEqualTo(fx("snapshot"));
        assertThat(jdbc.sql("select seq from doc_update where item_id = ?").param(item).query(Long.class).list())
                .as("what the first snapshot held is let go; the second one's stay").containsExactly(6L);

        TestDocWs c = open(user(Role.VIEWER), item);
        List<Message> got = c.until(Synced.class, WAIT);
        assertThat(updatesIn(got)).hasSize(1);
        assertThat(updatesIn(got).getFirst()).isEqualTo(fx("nextSnapshot"));
        assertThat(got.getLast()).isEqualTo(new Synced(6, false));
        assertThat(sa.get("/api/items/" + create(ItemType.BA_REQ) + "/document/versions").status()).isEqualTo(404);
    }

    private static String readable(String text) {
        return "{\"doc\":{\"type\":\"doc\",\"content\":[{\"type\":\"heading\",\"attrs\":{\"level\":2},\"content\":[{\"type\":\"text\",\"text\":\"개요\"}]},"
                + "{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"" + text + "\"}]}]}}";
    }

    private JsonNode documentRows(TestSession s, long item) {
        List<JsonNode> out = new ArrayList<>();
        for (JsonNode h : s.get("/api/items/" + item + "/history").json()) if ("document".equals(h.path("field").asString())) out.add(h);
        return jsonMapper.valueToTree(out);
    }

    private JsonNode search(TestSession s, String q) {
        long deadline = System.nanoTime() + WAIT.toNanos();
        JsonNode hits;
        do {
            hits = s.get("/api/projects/" + p + "/documents/search?q=" + URLEncoder.encode(q, StandardCharsets.UTF_8)).json();
        } while (hits.isEmpty() && System.nanoTime() < deadline);
        return hits;
    }

    @Test
    void whenQuietAWriterIsAskedForTheReadableCopyWhichFeedsSearchAndOneHistoryRow() {
        long item = screen();
        TestSession s = writer();
        TestDocWs a = open(s, item);
        TestDocWs viewer = open(user(Role.VIEWER), item);
        a.poll(Synced.class, WAIT);
        viewer.poll(Synced.class, WAIT);
        write(a, log(0));
        assertThat(a.poll(ReadableRequest.class, Duration.ofSeconds(8)).seq()).isEqualTo(1);
        assertThat(viewer.pollOrNull(ReadableRequest.class, Duration.ofMillis(100))).as("a reader is never asked").isNull();

        String word = "취소" + UUID.randomUUID().toString().substring(0, 6);
        a.send(YProtocol.readable(new Readable(1, readable("주문 " + word + " 화면입니다."))));
        JsonNode hits = search(s, word);
        assertThat(hits).hasSize(1);
        assertThat(hits.get(0).path("item").path("id").asLong()).isEqualTo(item);
        assertThat(hits.get(0).path("snippet").asString()).contains(word);

        JsonNode rows = documentRows(s, item);
        assertThat(rows).hasSize(1);
        String text = "개요\n주문 " + word + " 화면입니다.";
        assertThat(rows.get(0).path("newValue").path("chars").asInt()).isEqualTo(text.length());
        assertThat(rows.get(0).path("newValue").path("people").get(0).asLong()).isEqualTo(idOf(s));

        a.send(YProtocol.readable(new Readable(1, readable("주문 " + word + " 화면입니다.")))); // the same copy again
        viewer.send(YProtocol.readable(new Readable(1, readable("읽기만 하는 사람"))));
        a.send(YProtocol.readable(new Readable(9, readable("아직 없는 변경까지"))));
        a.send(YProtocol.readable(new Readable(1, "{\"doc\":{\"type\":\"doc\",\"content\":[{\"type\":\"script\"}]}}")));
        write(a, log(1));
        a.send(YProtocol.readable(new Readable(2, readable("바뀐 " + word))));
        a.send(YProtocol.readable(new Readable(1, readable("늦게 온 " + word))));
        write(a, log(2)); // the socket's messages go in order: the readables before it are done
        rows = documentRows(s, item);
        assertThat(rows).as("one row per copy that differs").hasSize(2);
        assertThat(search(s, "바뀐 " + word)).hasSize(1);
        assertThat(s.get("/api/projects/" + p + "/documents/search?q=" + URLEncoder.encode("늦게 온 " + word, StandardCharsets.UTF_8)).json()).isEmpty();
        assertThat(s.get("/api/projects/" + p + "/documents/search?q=" + URLEncoder.encode("읽기만", StandardCharsets.UTF_8)).json()).isEmpty();
        JsonNode spec = s.get("/api/items/" + item + "/spec").json().path("documents").path(String.valueOf(item));
        assertThat(spec.path("text").asString()).isEqualTo("개요\n바뀐 " + word);
        assertThat(spec.path("doc").path("content").get(0).path("type").asString()).isEqualTo("heading");
    }

    @Test
    void whenTheAskedWriterDropsBeforeAnsweringTheNextWriterIsAskedAtOnce() {
        long item = screen();
        TestSession s = writer();
        TestDocWs a = open(s, item);
        TestDocWs b = open(writer(), item);
        a.poll(Synced.class, WAIT);
        b.poll(Synced.class, WAIT);
        write(a, log(0));
        assertThat(a.poll(ReadableRequest.class, Duration.ofSeconds(8)).seq()).isEqualTo(1);
        assertThat(b.pollOrNull(ReadableRequest.class, Duration.ofMillis(100))).as("one writer is asked").isNull();

        a.drop();
        assertThat(b.poll(ReadableRequest.class, Duration.ofSeconds(2)).seq()).as("asked with no new change").isEqualTo(1);
        String word = "재요청" + UUID.randomUUID().toString().substring(0, 6);
        b.send(YProtocol.readable(new Readable(1, readable(word))));
        assertThat(search(s, word)).hasSize(1);
        assertThat(b.pollOrNull(ReadableRequest.class, Duration.ofMillis(500))).as("answered: asked no more").isNull();
    }

    private static String chip(String type, long id, String label) {
        return "{\"type\":\"" + type + "\",\"attrs\":{\"id\":" + id + ",\"label\":\"" + label + "\"}}";
    }

    private static String document(String... inline) {
        return "{\"doc\":{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"화면 \"}"
                + (inline.length == 0 ? "" : "," + String.join(",", inline)) + "]}]}}";
    }

    private void drain() {
        clock.advance(Duration.ofSeconds(1));
        RecordingLanes.with(context, lanes.toArray(LaneHandler[]::new)).drainNow();
    }

    private List<String> notes(long userId, long item) {
        return jdbc.sql("select kind || ':' || actor_id from notification where user_id = ? and item_id = ? order by id")
                .param(userId).param(item).query(String.class).list();
    }

    private List<Long> mentioned(long item) {
        return jdbc.sql("select target_id from item_mention where source_id = ? and field_key = 'document' order by target_id").param(item)
                .query(Long.class).list();
    }

    @Test
    void aReadableCopysChipsAreRecordedAndOnlyPeopleItNewlyNamesHearOfIt() {
        long item = screen();
        long program = create(ItemType.PROGRAM);
        TestSession s = writer();
        TestSession dev = user(Role.DEV, biz);
        TestSession dev2 = user(Role.DEV, biz);
        long me = idOf(s);
        long devId = idOf(dev);
        long dev2Id = idOf(dev2);
        TestDocWs a = open(s, item);
        a.poll(Synced.class, WAIT);
        drain();

        write(a, log(0));
        a.send(YProtocol.readable(new Readable(1, document(chip("itemMention", program, "PGM 처리"), chip("userMention", devId, "개발"),
                chip("userMention", me, "나")))));
        write(a, log(1)); // the socket's messages go in order: the copy before it is stored
        assertThat(mentioned(item)).containsExactly(program);
        drain();
        assertThat(notes(devId, item)).containsExactly("TEXT_MENTION:" + me);
        assertThat(notes(me, item)).as("the writer is never told").isEmpty();

        JsonNode by = s.get("/api/items/" + program + "/mentions").json().path("mentionedBy");
        assertThat(by).hasSize(1);
        assertThat(by.get(0).path("item").path("id").asLong()).isEqualTo(item);
        assertThat(by.get(0).path("field").asString()).isEqualTo("document");
        assertThat(by.get(0).path("fieldLabel").asString()).isEqualTo("문서");
        JsonNode note = dev.get("/api/projects/" + p + "/notifications").json().path("items").get(0);
        assertThat(note.path("summary").asString()).isEqualTo(s.get("/api/auth/me").json().path("displayName").asString() + "님이 문서에서 언급했습니다");
        assertThat(note.path("opens").asString()).isEqualTo("document");

        a.send(YProtocol.readable(new Readable(2, document(chip("itemMention", program, "PGM 처리"), chip("userMention", devId, "개발"),
                chip("userMention", dev2Id, "개발2")))));
        write(a, log(2));
        drain();
        assertThat(notes(devId, item)).as("still named, not newly").hasSize(1);
        assertThat(notes(dev2Id, item)).containsExactly("TEXT_MENTION:" + me);

        a.send(YProtocol.readable(new Readable(3, document())));
        write(a, log(3));
        assertThat(mentioned(item)).as("the chips taken out, the rows go").isEmpty();
        drain();
        assertThat(notes(devId, item)).hasSize(1);
    }

    /** A readable copy ({"doc", "markdown"}) of the {"doc"} JSON {@code document} gives. */
    private String withMarkdown(String document, Object markdown) {
        Map<String, Object> copy = new HashMap<>();
        copy.put("doc", jsonMapper.readTree(document).path("doc"));
        copy.put("markdown", markdown);
        return jsonMapper.writeValueAsString(copy);
    }

    private String markdownOf(long item) {
        return jdbc.sql("select markdown from doc where item_id = ?").param(item).query(String.class).single();
    }

    @Test
    void theReadableCopysMarkdownIsStoredWithItAlsoWhenOnlyTheMarkdownChanged() {
        long item = screen();
        TestSession s = writer();
        TestDocWs a = open(s, item);
        a.poll(Synced.class, WAIT);
        write(a, log(0));
        a.send(YProtocol.readable(new Readable(1, withMarkdown(document(), "화면 \\#1"))));
        write(a, log(1));
        assertThat(markdownOf(item)).isEqualTo("화면 \\#1");

        String table = "화면\n\n| 항목ID | 항목명 |\n| --- | --- |\n| ORD_NO | 주문번호 |\n";
        a.send(YProtocol.readable(new Readable(2, withMarkdown(document(), table))));
        write(a, log(2));
        assertThat(markdownOf(item)).as("the same JSON, a new IO row: the markdown follows").isEqualTo(table);
        assertThat(documentRows(s, item)).as("no history row for the markdown alone").hasSize(1);

        a.send(YProtocol.readable(new Readable(3, withMarkdown(document(chip("userMention", idOf(s), "나")), 5))));
        write(a, log(3));
        assertThat(markdownOf(item)).as("markdown that is not text refuses the copy").isEqualTo(table);
        assertThat(documentRows(s, item)).hasSize(1);
    }

    @Test
    void aCopyKeptWithoutMarkdownIsAskedForOnceMoreWhenAWriterOpensTheDocument() {
        long item = screen();
        TestSession s = writer();
        jdbc.sql("insert into doc (item_id, readable, text, readable_seq) values (?, '{\"type\":\"doc\",\"content\":[]}'::jsonb, '', 1)")
                .param(item).update();
        jdbc.sql("insert into doc_update (item_id, seq, data, user_id, at) values (?, 1, ?, ?, now())").param(item).param(log(0)).param(idOf(s))
                .update();
        TestDocWs a = open(s, item);
        assertThat(a.poll(Synced.class, WAIT).head()).isEqualTo(1);
        assertThat(a.poll(ReadableRequest.class, Duration.ofSeconds(8)).seq()).isEqualTo(1);
        a.send(YProtocol.readable(new Readable(1, withMarkdown(document(), "화면"))));
        write(a, log(1));
        assertThat(markdownOf(item)).isEqualTo("화면");
        assertThat(a.pollOrNull(ReadableRequest.class, Duration.ofMillis(200))).isNull();
    }

    @Test
    void theWriterWhoPutTheAtInIsTheActorWhoeverSendsTheCopyAndTheClaimWaitsForTheCopyThatHoldsIt() {
        long item = screen();
        TestSession sa = writer();
        TestSession sb = writer();
        TestSession dev = user(Role.DEV, biz);
        long aId = idOf(sa);
        long bId = idOf(sb);
        long devId = idOf(dev);
        TestDocWs a = open(sa, item);
        TestDocWs b = open(sb, item);
        a.poll(Synced.class, WAIT);
        b.poll(Synced.class, WAIT);
        drain();

        write(a, log(0));
        a.send(YProtocol.mentions(List.of(devId, bId)));
        write(a, log(1));
        b.send(YProtocol.readable(new Readable(1, document())));
        b.send(YProtocol.readable(new Readable(2, document(chip("userMention", devId, "개발"), chip("userMention", bId, "비")))));
        write(b, log(2)); // the socket's messages go in order: both copies are stored
        drain();
        assertThat(notes(devId, item)).as("the person who typed the @, not the sender").containsExactly("TEXT_MENTION:" + aId);
        assertThat(notes(bId, item)).as("named while their own browser sent the copy").containsExactly("TEXT_MENTION:" + aId);
        assertThat(notes(aId, item)).isEmpty();
    }

    @Test
    void aClaimOutlivesItsRoom_forgottenByARestartOrALongEmptyRoomItStillCreditsWhoPutTheAtIn() {
        long item = screen();
        TestSession sa = writer();
        TestSession sb = writer();
        TestSession dev = user(Role.DEV, biz);
        long aId = idOf(sa);
        long bId = idOf(sb);
        long devId = idOf(dev);
        TestDocWs a = open(sa, item);
        a.poll(Synced.class, WAIT);
        drain();
        a.send(YProtocol.mentions(List.of(devId)));
        write(a, log(0));
        a.close();
        forget(item); // what a restart does to the room, and the sweep to a room left empty

        TestDocWs b = open(sb, item);
        b.poll(Synced.class, WAIT);
        b.send(YProtocol.readable(new Readable(1, document(chip("userMention", devId, "개발")))));
        write(b, log(1));
        drain();
        assertThat(notes(devId, item)).as("the person who typed the @, not the sender after the restart").containsExactly("TEXT_MENTION:" + aId);
        assertThat(notes(bId, item)).isEmpty();
        assertThat(jdbc.sql("select count(*) from doc_claim where item_id = ?").param(item).query(Long.class).single())
                .as("used by the copy that holds it: gone").isZero();
    }

    /** Waits for the room's last socket to be gone, then forgets the room. */
    private void forget(long item) {
        for (int i = 0; i < 200 && rooms.open(item); i++) {
            rooms.evictEmpty();
            if (rooms.open(item)) LockSupport.parkNanos(10_000_000);
        }
        assertThat(rooms.open(item)).isFalse();
    }

    @Test
    void aClaimWhoseChipNeverReachesACopyTellsNoOneAndTheActorIsNeverToldOfThemself() {
        long item = screen();
        TestSession sa = writer();
        TestSession sb = writer();
        TestSession dev = user(Role.DEV, biz);
        long aId = idOf(sa);
        long bId = idOf(sb);
        long devId = idOf(dev);
        TestDocWs a = open(sa, item);
        TestDocWs b = open(sb, item);
        a.poll(Synced.class, WAIT);
        b.poll(Synced.class, WAIT);
        drain();

        a.send(YProtocol.mentions(List.of(aId, devId)));
        write(a, log(0));
        a.send(YProtocol.readable(new Readable(1, document(chip("userMention", aId, "나"))))); // dev's chip was taken out again
        write(a, log(1));
        drain();
        assertThat(notes(aId, item)).isEmpty();
        assertThat(notes(devId, item)).isEmpty();

        b.send(YProtocol.readable(new Readable(2, document(chip("userMention", aId, "나"), chip("userMention", devId, "개발")))));
        write(b, log(2));
        drain();
        assertThat(notes(devId, item)).as("no one claimed this chip: the sender is the actor").containsExactly("TEXT_MENTION:" + bId);
        assertThat(notes(aId, item)).as("a's own chip, claimed by a: still no note").isEmpty();
    }

    @Test
    void awarenessCarriesTheSignedInNameAndIsClearedWhenTheSocketCloses() {
        long item = screen();
        TestSession sa = writer();
        TestDocWs a = open(sa, item);
        TestDocWs b = open(user(Role.VIEWER), item);
        a.poll(Synced.class, WAIT);
        b.poll(Synced.class, WAIT);

        a.send(YProtocol.awareness(List.of(new AwarenessEntry(77, 1, "{\"user\":{\"name\":\"가짜\"},\"cursor\":{\"anchor\":1}}"))));
        AwarenessEntry seen = b.poll(Awareness.class, WAIT).entries().getFirst();
        JsonNode state = jsonMapper.readTree(seen.state());
        String name = sa.get("/api/auth/me").json().path("displayName").asString();
        assertThat(seen.client()).isEqualTo(77);
        assertThat(state.path("user").path("name").asString()).isEqualTo(name);
        assertThat(state.path("user").path("color").asString()).startsWith("#");
        assertThat(state.path("cursor").path("anchor").asInt()).isEqualTo(1);

        b.send(YProtocol.awareness(List.of(new AwarenessEntry(77, 2, "{\"cursor\":null}")))); // another socket's client
        assertThat(a.pollOrNull(Awareness.class, Duration.ofMillis(300))).isNull();

        TestDocWs c = open(user(Role.VIEWER), item);
        List<Message> got = c.until(Synced.class, WAIT);
        assertThat(got.stream().filter(Awareness.class::isInstance).map(m -> ((Awareness) m).entries().getFirst().client()).toList()).containsExactly(77L);

        a.close();
        AwarenessEntry gone = b.poll(Awareness.class, WAIT).entries().getFirst();
        assertThat(gone).isEqualTo(new AwarenessEntry(77, 2, "null"));
    }

    @Test
    void aSocketIsClosedForBytesThatAreNotAMessageForTooManyMessagesAndForTooLongAMessage() {
        long item = screen();
        TestSession s = writer();
        TestDocWs bad = open(s, item);
        bad.poll(Synced.class, WAIT);
        bad.send(new byte[] {77});
        assertThat(bad.awaitClose(WAIT)).isEqualTo(1007);

        TestDocWs fast = open(s, item);
        fast.poll(Synced.class, WAIT);
        try {
            for (int i = 0; i < 2_000 && !fast.isClosed(); i++) fast.send(YProtocol.queryAwareness());
        } catch (RuntimeException closedMeanwhile) {
            // the server closed it while we were still sending
        }
        assertThat(fast.awaitClose(WAIT)).isEqualTo(4429);

        TestDocWs big = open(s, item);
        big.poll(Synced.class, WAIT);
        byte[] tooLong = new byte[8 * 1024 * 1024 + 1];
        Arrays.fill(tooLong, (byte) 1);
        try {
            big.send(tooLong);
        } catch (RuntimeException closedMeanwhile) {
            // ditto
        }
        assertThat(big.awaitClose(WAIT)).isEqualTo(1009);
    }

    @Test
    void aDocumentOpensOnlyForALiveItemWhoseTypeHasOne() {
        TestSession s = writer();
        assertThat(s.get("/api/projects/" + p + "/templates/SCREEN?biz=").json().path("document").asBoolean()).isTrue();
        assertThat(s.get("/api/projects/" + p + "/templates/BA_REQ?biz=").json().path("document").asBoolean()).isFalse();
        assertThat(open(s, create(ItemType.BA_REQ)).awaitClose(WAIT)).isEqualTo(4404);
        assertThat(open(s, 999_999_999L).awaitClose(WAIT)).isEqualTo(4404);
        assertThatThrownBy(() -> anon().docWs(screen())).isInstanceOf(CompletionException.class)
                .cause().isInstanceOfSatisfying(WebSocketHandshakeException.class, e -> assertThat(e.getResponse().statusCode()).isEqualTo(401));

        long item = screen();
        TestDocWs a = open(s, item);
        a.poll(Synced.class, WAIT);
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(), List.of(item), List.of(), List.of())).rejected()).isEmpty();
        assertThat(a.awaitClose(WAIT)).isEqualTo(4404);
        assertThat(open(s, item).awaitClose(WAIT)).isEqualTo(4404);
    }
}
