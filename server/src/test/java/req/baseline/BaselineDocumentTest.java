package req.baseline;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.doc.DocThinner;
import req.item.Batch;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * A 기준선 keeps every document as it was, its drawing too: its Yjs state by the kept snapshot (which 버전 기록's thinning
 * then never drops) and the updates after it, and its readable copy. The bytes are those real Yjs and TipTap made
 * (src/test/resources/doc/drawing.json): updates 1 to 4 are the text, the drawing, a move and more text, the snapshot
 * holds all four, and 5 puts the first text back.
 */
class BaselineDocumentTest extends IntegrationTest {

    private static JsonNode fx;

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired BaselineService baselines;
    @Autowired DocThinner thinner;
    @Autowired DataSource dataSource;

    private UserPrincipal admin;
    private TestSession adminApi;
    private long p;

    @BeforeAll
    static void fixtures() throws Exception {
        fx = JsonMapper.shared().readTree(Files.readString(Path.of("src/test/resources/doc/drawing.json")));
    }

    private static byte[] b64(String key) {
        return Base64.getDecoder().decode(fx.path(key).asString());
    }

    @BeforeEach
    void project() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        adminApi = admin();
        p = projects.createProject("D" + UUID.randomUUID().toString().substring(0, 8), "문서 기준선", null);
        projects.createBiz(p, "BD", "문서업무");
    }

    private long create(ItemType type, String name) {
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, Map.of("name", name, "biz", "문서업무"))), List.of(), List.of(),
                List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void update(long item, long seq, byte[] data) {
        jdbc.sql("insert into doc_update (item_id, seq, data, user_id, at) values (?, ?, ?, ?, now())").param(item).param(seq).param(data)
                .param(admin.id()).update();
    }

    /** A kept snapshot at seq, made long ago (so thinning would drop it), and the updates it covers let go as compaction does. */
    private long snapshot(long item, long seq, byte[] data, long trimUpTo) {
        Instant longAgo = Instant.parse("2025-01-06T03:00:00Z").plusSeconds(seq * 60);
        long id = jdbc.sql("""
                insert into doc_snapshot (item_id, seq, data, state_vector, made_by, made_at, people, first_at, last_at)
                values (?, ?, ?, ?, ?, ?, ?::bigint[], ?, ?) returning id""")
                .param(item).param(seq).param(data).param(b64("stateVector")).param(admin.id()).param(longAgo.atOffset(java.time.ZoneOffset.UTC))
                .param("{" + admin.id() + "}").param(longAgo.atOffset(java.time.ZoneOffset.UTC)).param(longAgo.atOffset(java.time.ZoneOffset.UTC))
                .query(Long.class).single();
        jdbc.sql("delete from doc_update where item_id = ? and seq <= ?").param(item).param(trimUpTo).update();
        return id;
    }

    private void readable(long item, String doc, String drawing, long seq) {
        jdbc.sql("update doc set readable = ?::jsonb, text = '', markdown = '', drawing = ?::jsonb, readable_seq = ? where item_id = ?")
                .param(doc).param(drawing).param(seq).param(item).update();
    }

    private static String paragraphs(String... texts) {
        StringBuilder b = new StringBuilder("{\"type\":\"doc\",\"content\":[");
        for (int i = 0; i < texts.length; i++) {
            if (i > 0) b.append(',');
            b.append("{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"").append(texts[i]).append("\"}]}");
        }
        return b.append("]}").toString();
    }

    private static String drawing(int x) {
        return "[{\"id\":1,\"kind\":\"button\",\"x\":" + x + ",\"y\":40,\"w\":96,\"h\":32,\"z\":1,\"text\":\"조회\",\"picture\":null}]";
    }

    /** The 화면 of the fixture: updates 1 to 4 under the snapshot, 5 after it, its copy saying 첫 판 and one button. */
    private long screenWithDocument() {
        long s = create(ItemType.SCREEN, "주문 화면");
        jdbc.sql("insert into doc (item_id) values (?)").param(s).update();
        update(s, 1, b64("text"));
        update(s, 2, b64("drawing"));
        update(s, 3, b64("move"));
        update(s, 4, b64("text2"));
        snapshot(s, 4, b64("snapshot"), 0);
        update(s, 5, b64("restore"));
        readable(s, paragraphs("첫 판"), drawing(40), 5);
        return s;
    }

    private long take(String name) {
        TestResponse r = adminApi.post("/api/projects/" + p + "/baselines", Map.of("name", name));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json().path("id").asLong();
    }

    /** The updates GET .../documents/{id} answers with, in order (req.doc.YProtocol#updates). */
    private List<byte[]> kept(long baseline, long item) {
        TestResponse r = adminApi.get("/api/projects/" + p + "/baselines/" + baseline + "/documents/" + item);
        assertThat(r.status()).isEqualTo(200);
        return updates(r.body());
    }

    private static List<byte[]> updates(byte[] body) {
        int[] at = {0};
        long n = varUint(body, at);
        List<byte[]> out = new ArrayList<>();
        for (long i = 0; i < n; i++) {
            int len = (int) varUint(body, at);
            byte[] u = new byte[len];
            System.arraycopy(body, at[0], u, 0, len);
            at[0] += len;
            out.add(u);
        }
        assertThat(at[0]).isEqualTo(body.length);
        return out;
    }

    private static long varUint(byte[] b, int[] at) {
        long n = 0;
        int shift = 0;
        while (true) {
            int x = b[at[0]++] & 0xff;
            n |= (long) (x & 0x7f) << shift;
            if (x < 0x80) return n;
            shift += 7;
        }
    }

    private JsonNode diff(long item, long baseline) {
        TestResponse r = adminApi.get("/api/items/" + item + "/baseline-diff?baseline=" + baseline);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    @Test
    void aDocumentAndItsDrawingComeBackAsTheyWereAfterLaterEditsCompactionsAndThinning() {
        long s = screenWithDocument();
        long b = take("현행 확정 기준선");
        assertThat(adminApi.get("/api/projects/" + p + "/baselines").json().get(0).path("documentCount").asInt()).isEqualTo(1);

        update(s, 6, b64("move"));
        snapshot(s, 6, b64("snapshot"), 4);
        update(s, 7, b64("text2"));
        snapshot(s, 7, b64("snapshot"), 6);
        readable(s, paragraphs("둘째 판"), drawing(120), 7);
        assertThat(jdbc.sql("select count(*) from doc_update where item_id = ? and seq = 5").param(s).query(Long.class).single()).isZero();
        thinner.thin(List.of(s), Instant.now().plus(Duration.ofDays(400)));

        List<byte[]> state = kept(b, s);
        assertThat(state).hasSize(2);
        assertThat(state.get(0)).isEqualTo(b64("snapshot"));
        assertThat(state.get(1)).isEqualTo(b64("restore"));
        assertThat(jdbc.sql("select seq from doc_snapshot where item_id = ? order by seq").param(s).query(Long.class).list()).containsExactly(4L, 7L);

        assertThat(adminApi.delete("/api/projects/" + p + "/baselines/" + b, Map.of()).status()).isEqualTo(204);
        thinner.thin(List.of(s), Instant.now().plus(Duration.ofDays(400)));
        assertThat(jdbc.sql("select seq from doc_snapshot where item_id = ? order by seq").param(s).query(Long.class).list()).containsExactly(7L);
    }

    @Test
    void aBaselineKeepsNoDocumentOfAnItemThatHasNoneAndAnswers404ForIt() {
        long bare = create(ItemType.SCREEN, "문서 없는 화면");
        long b = take("현행 확정 기준선");
        assertThat(adminApi.get("/api/projects/" + p + "/baselines/" + b + "/documents/" + bare).status()).isEqualTo(404);
        assertThat(adminApi.get("/api/projects/" + p + "/baselines").json().get(0).path("documentCount").asInt()).isZero();
        assertThat(diff(bare, b).path("document").isNull()).isTrue();
    }

    @Test
    void comparingADocumentGivesItsChangedParagraphAndWhetherTheDrawingChanged() {
        long s = screenWithDocument();
        long same = screenWithDocument();
        long b = take("현행 확정 기준선");
        update(s, 6, b64("move"));
        readable(s, paragraphs("둘째 판"), drawing(120), 6);

        JsonNode changed = diff(s, b);
        assertThat(changed.path("state").asString()).isEqualTo("CHANGED");
        assertThat(changed.path("changed").size()).isZero();
        JsonNode doc = changed.path("document");
        assertThat(doc.path("before").asBoolean()).isTrue();
        assertThat(doc.path("after").asBoolean()).isTrue();
        assertThat(doc.path("drawingChanged").asBoolean()).isTrue();
        assertThat(doc.path("blocks").size()).isEqualTo(1);
        assertThat(doc.path("blocks").get(0).path("change").asString()).isEqualTo("CHANGED");
        assertThat(doc.path("blocks").get(0).path("before").path("text").asString()).isEqualTo("첫 판");
        assertThat(doc.path("blocks").get(0).path("after").path("text").asString()).isEqualTo("둘째 판");
        assertThat(doc.path("blocks").get(0).path("after").path("kind").asString()).isEqualTo("PARAGRAPH");

        JsonNode unchanged = diff(same, b);
        assertThat(unchanged.path("state").asString()).isEqualTo("SAME");
        assertThat(unchanged.path("document").path("blocks").size()).isZero();
        assertThat(unchanged.path("document").path("drawingChanged").asBoolean()).isFalse();
    }

    /**
     * A copy from before B1 did not say what the drawing was: a 화면 whose document took an update since counts its drawing
     * as changed, and a 프로세스명세서, which has none, never does.
     */
    @Test
    void aDrawingNoCopySawCountsAsChangedOnceTheDocumentTookAnUpdateAndOnlyOnAScreen() {
        long s = screenWithDocument();
        long process = create(ItemType.PROCESS, "주문 프로세스");
        jdbc.sql("insert into doc (item_id) values (?)").param(process).update();
        update(process, 1, b64("text"));
        for (long id : List.of(s, process)) jdbc.sql("update doc set drawing = null where item_id = ?").param(id).update();
        long b = take("현행 확정 기준선");
        assertThat(diff(s, b).path("document").path("drawingChanged").asBoolean()).isFalse();

        update(s, 6, b64("move"));
        update(process, 2, b64("text2"));

        assertThat(diff(s, b).path("document").path("drawingChanged").asBoolean()).isTrue();
        assertThat(diff(process, b).path("document").path("drawingChanged").asBoolean()).isFalse();
    }

    /**
     * As with cells: the creation is held after its first read while a document takes an update and a new readable copy,
     * so a copy taken in more than one snapshot would hold them.
     */
    @Test
    void aDocumentEditedWhileABaselineIsTakenIsWhollyAfterIt() throws Exception {
        long s = screenWithDocument();
        var pool = Executors.newSingleThreadExecutor();
        long during;
        try (Connection blocker = dataSource.getConnection()) {
            blocker.setAutoCommit(false);
            try (var st = blocker.prepareStatement("insert into baseline (project_id, name, stage_id, created_by, created_at, item_count, link_count, "
                    + "labels) values (?, '현행 확정 기준선', (select min(id) from baseline_stage where project_id = ?), ?, now(), 0, 0, '{}')")) {
                st.setLong(1, p);
                st.setLong(2, p);
                st.setLong(3, admin.id());
                st.executeUpdate();
            }
            Future<BaselineView> taking = pool.submit(() -> baselines.create(admin, p, "현행 확정 기준선", null, null));
            waitUntilBlocked();
            update(s, 6, b64("move"));
            readable(s, paragraphs("둘째 판"), drawing(120), 6);
            blocker.rollback();
            during = taking.get(30, TimeUnit.SECONDS).id();
        } finally {
            pool.shutdownNow();
        }
        assertThat(kept(during, s)).hasSize(2);
        JsonNode d = diff(s, during);
        assertThat(d.path("document").path("blocks").get(0).path("before").path("text").asString()).isEqualTo("첫 판");
        assertThat(d.path("document").path("drawingChanged").asBoolean()).isTrue();

        long after = take("다음 기준선");
        assertThat(kept(after, s)).hasSize(3);
        assertThat(diff(s, after).path("state").asString()).isEqualTo("SAME");
    }

    private void waitUntilBlocked() throws InterruptedException {
        long deadline = System.nanoTime() + Duration.ofSeconds(20).toNanos();
        while (System.nanoTime() < deadline) {
            long waiting = jdbc.sql("select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query like 'insert into baseline %'")
                    .query(Long.class).single();
            if (waiting > 0) return;
            Thread.sleep(20);
        }
        throw new AssertionError("the creation never waited on the blocking baseline");
    }
}
