package req.doc;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.test.context.TestPropertySource;
import req.auth.Role;
import req.auth.UserDirectory;
import req.doc.YProtocol.Ack;
import req.doc.YProtocol.Readable;
import req.doc.YProtocol.Synced;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.support.IntegrationTest;
import req.support.TestDocWs;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * Readable copies of one document reach the database at most once a readable-gap (F2: three people typing in one 문서
 * sent 1.3 a second, each an 이력 row and a 내용 변경): one that comes sooner waits, the newest of those is stored once
 * the gap has passed, and one after a quiet gap is stored at once.
 */
@TestPropertySource(properties = "req.doc.readable-gap=1s")
class DocReadableGapTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(5);

    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Autowired DocRooms rooms;
    @Value("${req.doc.readable-gap}") Duration gap;

    private final List<TestDocWs> sockets = new ArrayList<>();
    private long p;

    @AfterEach
    void closeSockets() {
        sockets.forEach(TestDocWs::close);
    }

    /** A 화면 of a new 업무 of the first project, and the 업무's code. */
    private Map.Entry<Long, String> screen() {
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        String biz = "G" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))""")
                .param(p).param(biz).param(biz).param(p).update();
        long bizId = jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(biz).query(Long.class).single();
        Map<String, Object> values = new HashMap<>(Map.of("name", "셋이 쓰는 화면", "biz", bizId));
        var admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return Map.entry(r.createdIds().getFirst(), biz);
    }

    /** A writer who closes the tab right after a copy (the page's last one, sent as it goes) leaves it to be stored. */
    @Test
    void aCopyWaitingWhenItsWriterLeavesIsStored() throws Exception {
        var target = screen();
        TestSession s = user(Role.BA, target.getValue());
        TestDocWs ws = s.docWs(target.getKey());
        sockets.add(ws);
        ws.poll(Synced.class, WAIT);
        JsonNode log = YUpdateTest.fixture().path("compaction").path("log");
        ws.send(YProtocol.update(YUpdateTest.bytes(log.get(0))));
        ws.poll(Ack.class, WAIT);
        String word = "닫힘" + UUID.randomUUID().toString().substring(0, 6);
        ws.send(YProtocol.readable(new Readable(1, readable(word + " 처음"))));
        assertThat(search(s, word + " 처음")).hasSize(1);
        ws.send(YProtocol.readable(new Readable(1, readable(word + " 닫기 전"))));
        ws.close();
        assertThat(search(s, word + " 닫기 전")).as("stored once the gap passed, with nobody in the room").hasSize(1);
    }

    /** A server stopping stores the copies still waiting for the gap: a restart would lose them otherwise. */
    @Test
    void stoppingStoresTheCopiesThatWait() throws Exception {
        var target = screen();
        TestSession s = user(Role.BA, target.getValue());
        TestDocWs ws = s.docWs(target.getKey());
        sockets.add(ws);
        ws.poll(Synced.class, WAIT);
        ws.send(YProtocol.update(YUpdateTest.bytes(YUpdateTest.fixture().path("compaction").path("log").get(0))));
        ws.poll(Ack.class, WAIT);
        String word = "멈춤" + UUID.randomUUID().toString().substring(0, 6);
        ws.send(YProtocol.readable(new Readable(1, readable(word + " 처음"))));
        assertThat(search(s, word + " 처음")).hasSize(1);
        ws.send(YProtocol.readable(new Readable(1, readable(word + " 멈추기 전"))));
        ws.send(YProtocol.update(YUpdateTest.bytes(YUpdateTest.fixture().path("compaction").path("log").get(1))));
        ws.poll(Ack.class, WAIT); // the socket's messages go in order: the copy came, and waits for the gap
        rooms.storeWaiting();
        assertThat(jdbc.sql("select text from doc where item_id = ?").param(target.getKey()).query(String.class).single())
                .as("stored at once").contains(word + " 멈추기 전");
    }

    @Test
    void copiesFromThreeWritersWithinTheGapAreStoredOnceTheNewest() throws Exception {
        var target = screen();
        long item = target.getKey();
        String biz = target.getValue();

        List<TestDocWs> ws = new ArrayList<>();
        TestSession s = null;
        for (int i = 0; i < 3; i++) {
            s = user(Role.BA, biz);
            ws.add(s.docWs(item));
            sockets.add(ws.getLast());
            ws.getLast().poll(Synced.class, WAIT);
        }
        JsonNode log = YUpdateTest.fixture().path("compaction").path("log");
        for (int i = 0; i < 3; i++) {
            ws.get(i).send(YProtocol.update(YUpdateTest.bytes(log.get(i))));
            ws.get(i).poll(Ack.class, WAIT);
        }

        String word = "셋" + UUID.randomUUID().toString().substring(0, 6);
        long start = System.nanoTime();
        for (int k = 0; k < 8; k++) ws.get(k % 3).send(YProtocol.readable(new Readable(1 + k / 4, readable(word + " 차례" + k))));
        ws.get(2).send(YProtocol.readable(new Readable(3, readable(word + " 마지막"))));
        assertThat(search(s, word + " 마지막")).as("the newest copy").hasSize(1);
        Duration took = Duration.ofNanos(System.nanoTime() - start);
        assertThat(documentRows(s, item)).as("nine copies within the gap: the first, then the newest").hasSize(2);
        assertThat(took).as("the newest waited for the gap").isGreaterThanOrEqualTo(gap.minusMillis(100));

        Thread.sleep(gap.toMillis() + 200);
        start = System.nanoTime();
        ws.getFirst().send(YProtocol.readable(new Readable(3, readable(word + " 조용한 뒤"))));
        assertThat(search(s, word + " 조용한 뒤")).hasSize(1);
        assertThat(Duration.ofNanos(System.nanoTime() - start)).as("after a quiet gap: at once").isLessThan(gap);
        assertThat(documentRows(s, item)).hasSize(3);
    }

    private static String readable(String text) {
        return "{\"doc\":{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"" + text + "\"}]}]}}";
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
}
