package req.ops;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import req.auth.Role;
import req.support.IntegrationTest;
import req.support.TempStorage;
import req.support.TestResponse;
import tools.jackson.databind.JsonNode;

/** The watcher's status file (container/req/watch.sh) as admins see it: GET /api/admin/ops-status. */
class OpsStatusTest extends IntegrationTest {

    private static final Path FILE = TempStorage.dir().resolveSibling(TempStorage.dir().getFileName() + "-ops-status.json");

    @DynamicPropertySource
    static void statusFile(DynamicPropertyRegistry registry) {
        registry.add("req.ops.status-file", FILE::toString);
    }

    @AfterEach
    void removeFile() throws IOException {
        Files.deleteIfExists(FILE);
    }

    private void write(String json) {
        try {
            Files.writeString(FILE, json);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private long now() {
        return clock.instant().getEpochSecond();
    }

    @Test
    void noFileYetIsNotWatchedAndShowsNothing() {
        TestResponse r = admin().get("/api/admin/ops-status");
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path("watched").asBoolean()).isFalse();
        assertThat(r.json().path("problems").size()).isZero();
    }

    @Test
    void showsTheWatchersProblemsToAnAdmin() {
        long now = now();
        write("""
                {"version":1,"name":"req","host":"vm1","checkedAt":%d,"problems":[
                  {"check":"disk_data","level":"warn","message":"디스크 여유 공간이 적습니다: /var/lib/req (/) 3.1GB 남음 (9%%)","since":%d},
                  {"check":"backup","level":"crit","message":"마지막 백업이 2일 전입니다","since":%d}]}
                """.formatted(now - 60, now - 3600, now - 7200));
        JsonNode s = admin().get("/api/admin/ops-status").json();
        assertThat(s.path("watched").asBoolean()).isTrue();
        assertThat(s.path("stale").asBoolean()).isFalse();
        assertThat(s.path("checkedAt").asLong()).isEqualTo(now - 60);
        assertThat(s.path("problems").size()).isEqualTo(2);
        assertThat(s.path("problems").get(0).path("check").asString()).isEqualTo("disk_data");
        assertThat(s.path("problems").get(0).path("message").asString()).contains("3.1GB");
        assertThat(s.path("problems").get(1).path("level").asString()).isEqualTo("crit");
        assertThat(s.path("problems").get(1).path("since").asLong()).isEqualTo(now - 7200);
    }

    @Test
    void anAllClearFileShowsNothing() {
        write("{\"version\":1,\"name\":\"req\",\"checkedAt\":%d,\"problems\":[]}".formatted(now()));
        JsonNode s = admin().get("/api/admin/ops-status").json();
        assertThat(s.path("watched").asBoolean()).isTrue();
        assertThat(s.path("problems").size()).isZero();
    }

    @Test
    void aWatcherThatStoppedIsAProblemItself() {
        write("{\"version\":1,\"name\":\"req-b\",\"checkedAt\":%d,\"problems\":[]}".formatted(now() - 25 * 60));
        JsonNode s = admin().get("/api/admin/ops-status").json();
        assertThat(s.path("stale").asBoolean()).isTrue();
        assertThat(s.path("problems").size()).isEqualTo(1);
        assertThat(s.path("problems").get(0).path("check").asString()).isEqualTo("watch");
        assertThat(s.path("problems").get(0).path("message").asString()).contains("req-b-watch.timer");
    }

    @Test
    void anUnreadableFileIsShownAsOneWarningAndUnknownEntriesAreDropped() {
        write("{not json");
        JsonNode s = admin().get("/api/admin/ops-status").json();
        assertThat(s.path("problems").size()).isEqualTo(1);
        assertThat(s.path("problems").get(0).path("message").asString()).contains("읽지 못했습니다");

        write("""
                {"checkedAt":%d,"problems":[{"check":"disk","level":"info","message":"x"},{"check":"../x","level":"warn","message":"y"},
                  {"check":"db","level":"crit","message":""},{"check":"app","level":"crit","message":"서버가 응답하지 않습니다"}]}
                """.formatted(now()));
        s = admin().get("/api/admin/ops-status").json();
        assertThat(s.path("problems").size()).isEqualTo(1);
        assertThat(s.path("problems").get(0).path("check").asString()).isEqualTo("app");
    }

    @Test
    void onlyAnAdminMayReadIt() {
        write("{\"checkedAt\":%d,\"problems\":[{\"check\":\"backup\",\"level\":\"crit\",\"message\":\"m\"}]}".formatted(now()));
        assertThat(user(Role.PM).get("/api/admin/ops-status").status()).isEqualTo(403);
        assertThat(user(Role.BA).get("/api/admin/ops-status").status()).isEqualTo(403);
        assertThat(anon().get("/api/admin/ops-status").status()).isEqualTo(401);
    }
}
