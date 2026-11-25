package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter;
import req.auth.Role;
import req.meta.ItemType;

class ExportControllerTest extends ExportFixture {

    @Autowired RequestMappingHandlerAdapter mvc;

    @BeforeEach
    void setUp() {
        setUpProject();
    }

    @AfterEach
    void restoreClock() {
        clock.set(Instant.now());
    }

    private Map<String, Object> body(List<Long> ids, String... columns) {
        return Map.of("type", "SCREEN", "itemIds", ids, "columns", List.of(columns));
    }

    /**
     * The workbook streams as an async request (StreamingResponseBody). Without spring.mvc.async.request-timeout the
     * container's 30s applies, and a large export to a slow client is cut off mid-file into a corrupt xlsx.
     */
    @Test
    void aStreamedExportMayTakeTenMinutesNotTheContainers30Seconds() {
        assertThat(ReflectionTestUtils.getField(mvc, "asyncRequestTimeout")).isEqualTo(Duration.ofMinutes(10).toMillis());
    }

    @Test
    void fileNameIsProjectLabelAndKstDateInContentDisposition() {
        // 2026-11-24 00:30 KST is still the 23rd in UTC: the name takes the KST date
        clock.set(Instant.parse("2026-11-23T15:30:00Z"));
        long s = item(ItemType.SCREEN, Map.of("name", "계좌조회"));
        var r = loginFresh(uniqueLogin(), Role.VIEWER).post("/api/projects/" + project + "/export", body(List.of(s), "code", "name"));
        assertThat(r.status()).isEqualTo(200);
        String cd = r.header("Content-Disposition");
        assertThat(cd).startsWith("attachment;").contains("filename*=UTF-8''" + URLEncoder.encode("신원장_화면_20261124.xlsx", StandardCharsets.UTF_8));
        assertThat(r.header("Content-Type")).isEqualTo("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        var rows = read(r.body());
        assertThat(texts(rows.get(0))).containsExactly("화면ID", "화면명");
        assertThat(texts(rows.get(1)).get(1)).isEqualTo("계좌조회");
    }

    @Test
    void illegalFileNameCharactersAreStrippedFromTheProjectName() {
        jdbc.sql("update project set name = ? where id = ?").param("a/b:c*d?e\"f<g>h|i\\j").param(project).update();
        clock.set(Instant.parse("2026-01-02T03:00:00Z"));
        var r = admin().post("/api/projects/" + project + "/export", body(List.of(), "code"));
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.header("Content-Disposition")).contains("filename*=UTF-8''" + URLEncoder.encode("abcdefghij_화면_20260102.xlsx", StandardCharsets.UTF_8));
    }

    @Test
    void unknownColumnIs400InvalidColumnAndNothingIsStreamed() {
        var r = admin().post("/api/projects/" + project + "/export", body(List.of(), "code", "fields.nope"));
        assertThat(r.status()).isEqualTo(400);
        assertThat(r.json().path("code").asString()).isEqualTo("INVALID_COLUMN");
        assertThat(r.header("Content-Disposition")).isEmpty();
    }

    @Test
    void clientLabelsAreNotTrusted() {
        long s = item(ItemType.SCREEN, Map.of("name", "n"));
        var payload = Map.of("type", "SCREEN", "itemIds", List.of(s), "columns", List.of("name"), "labels", Map.of("name", "해킹"),
                "widths", Map.of("name", 100));
        var r = admin().post("/api/projects/" + project + "/export", payload);
        assertThat(r.status()).isEqualTo(200);
        assertThat(texts(read(r.body()).get(0))).containsExactly("화면명");
    }

    @Test
    void moreThanFiftyThousandIdsIs400() {
        var ids = new ArrayList<Long>();
        for (long i = 1; i <= 50_001; i++) ids.add(i);
        var r = admin().post("/api/projects/" + project + "/export", body(ids, "code"));
        assertThat(r.status()).isEqualTo(400);
        assertThat(r.json().path("code").asString()).isEqualTo("BATCH_TOO_LARGE");
    }

    @Test
    void unknownProjectIs404AndAnonymousIs401() {
        assertThat(admin().post("/api/projects/999999999/export", body(List.of(), "code")).status()).isEqualTo(404);
        assertThat(anon().post("/api/projects/" + project + "/export", body(List.of(), "code")).status()).isEqualTo(401);
    }

    @Test
    void everySignedInRoleMayExport() {
        long s = item(ItemType.SCREEN, Map.of("name", "n"));
        for (Role role : Role.values()) {
            if (role == Role.ADMIN) continue;
            var r = loginFresh(uniqueLogin(), role).post("/api/projects/" + project + "/export", body(List.of(s), "name"));
            assertThat(r.status()).as(role.name()).isEqualTo(200);
        }
    }
}
