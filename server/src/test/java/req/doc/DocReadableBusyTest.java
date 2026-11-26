package req.doc;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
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
import req.doc.YProtocol.ReadableRequest;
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

/** Writing that never pauses for readable-idle is still asked for the readable copy, readable-busy after it began. */
@TestPropertySource(properties = "req.doc.readable-busy=1500ms")
class DocReadableBusyTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(5);
    /** Between two writes: well under readable-idle, so only readable-busy can ask. */
    private static final Duration EVERY = Duration.ofMillis(400);

    @Autowired ItemService items;
    @Autowired UserDirectory directory;
    @Value("${req.doc.readable-idle}") Duration readableIdle;
    @Value("${req.doc.readable-busy}") Duration readableBusy;

    private TestDocWs ws;

    @AfterEach
    void closeSocket() {
        if (ws != null) ws.close();
    }

    @Test
    void aWriterWhoNeverPausesIsAskedForTheReadableCopyOnceReadableBusyHasPassed() throws Exception {
        long p = jdbc.sql("select min(id) from project").query(Long.class).single();
        String biz = "B" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        jdbc.sql("""
                insert into biz (project_id, code, name, sort_key)
                values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))""")
                .param(p).param(biz).param(biz).param(p).update();
        long bizId = jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(biz).query(Long.class).single();
        Map<String, Object> values = new HashMap<>();
        values.put("name", "쉬지 않고 쓰는 화면");
        values.put("biz", bizId);
        var admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();

        TestSession s = user(Role.BA, biz);
        ws = s.docWs(r.createdIds().getFirst());
        ws.poll(Synced.class, WAIT);
        JsonNode log = YUpdateTest.fixture().path("compaction").path("log");
        long first = 0;
        ReadableRequest asked = null;
        for (int i = 0; i < log.size() && asked == null; i++) {
            ws.send(YProtocol.update(YUpdateTest.bytes(log.get(i))));
            ws.poll(Ack.class, WAIT);
            if (i == 0) first = System.nanoTime();
            asked = ws.pollOrNull(ReadableRequest.class, EVERY);
        }
        Duration took = Duration.ofNanos(System.nanoTime() - first);

        assertThat(asked).as("asked while no gap reached readable-idle (%s)", readableIdle).isNotNull();
        // counted from the first ACK, a little after the server's clock started; the sweep runs every 250 ms
        assertThat(took).isGreaterThan(readableBusy.minusMillis(100)).isLessThan(readableBusy.plusMillis(750));
    }
}
