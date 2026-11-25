package req.change;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import req.auth.Role;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

/**
 * The e2e server's configuration with its lanes on, as the server runs them: a grid edit sent over the socket is queued
 * and taken by its lanes within a second of its ack; NOTIFY has told the screen's owner by then.
 */
@ActiveProfiles("e2e")
@TestPropertySource(properties = "req.changes.background=true")
class LiveQueueTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(10);

    @Autowired ProjectService projects;
    @Autowired ChangeReactor reactor;

    /**
     * Running lanes would take rows that later tests assert on. The context is not closed instead: closing it stops the
     * database container every cached context shares.
     */
    @AfterEach
    void stopTheLanes() {
        reactor.stop();
    }

    private long queued(long p) {
        return jdbc.sql("select count(*) from change_queue where project_id = ?").param(p).query(Long.class).single();
    }

    @Test
    void aGridEditLeavesTheQueueEmptyWithinASecondOfItsAck() throws Exception {
        long p = projects.createProject("L" + UUID.randomUUID().toString().substring(0, 8), "살아 있는 큐", null);
        TestSession s = admin();
        String login = uniqueLogin();
        createUser(login, Role.DEV);
        long owner = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        long screen = s.post("/api/projects/" + p + "/batch",
                        Map.of("creates", List.of(Map.of("type", "SCREEN", "values", Map.of("name", "화면", "owner", owner)))))
                .json().path("createdIds").get(0).asLong();
        try (TestWs ws = s.ws()) {
            ws.send(Map.of("t", "hello", "build", "dev"));
            ws.poll("hello", WAIT);
            String op = UUID.randomUUID().toString();
            ws.send(Map.of("t", "batch", "op", op, "project", p,
                    "batch", Map.of("edits", List.of(Map.of("itemId", screen, "field", "name", "value", "고친 화면")))));
            JsonNode ack = ws.poll("ack", WAIT);
            long acked = System.nanoTime();
            assertThat(ack.path("op").asString()).isEqualTo(op);
            assertThat(ack.path("rejected")).isEmpty();

            long left = queued(p);
            while (left > 0 && System.nanoTime() - acked < Duration.ofSeconds(1).toNanos()) {
                Thread.sleep(5);
                left = queued(p);
            }
            long ms = (System.nanoTime() - acked) / 1_000_000;
            assertThat(left).as("rows left %d ms after the ack", ms).isZero();
            System.out.printf("LIVE_QUEUE change_queue of the project empty %d ms after the ack%n", ms);
        }
        assertThat(jdbc.sql("select kind from notification where item_id = ? and user_id = ? order by id").param(screen).param(owner).query(String.class)
                .list()).as("NOTIFY told the owner").containsExactly("ASSIGNED", "CHANGE");
    }
}
