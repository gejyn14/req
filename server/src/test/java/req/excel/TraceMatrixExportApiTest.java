package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import req.auth.Role;
import req.meta.ItemType;
import req.meta.LinkType;

/** POST /api/projects/{p}/trace-matrix/export: the body the page sends, the file every signed-in role gets back. */
class TraceMatrixExportApiTest extends ExportFixture {

    private long biz;
    private long ba;

    @BeforeEach
    void setUp() {
        setUpProject();
        biz = item(ItemType.BIZ_REQ, Map.of("code", "REQ-H-1", "name", "현업"));
        ba = item(ItemType.BA_REQ, Map.of("code", "REQ-B-1", "name", "BA"));
        link(LinkType.REFINES, biz, ba);
    }

    @AfterEach
    void restoreClock() {
        clock.set(Instant.now());
    }

    private String path() {
        return "/api/projects/" + project + "/trace-matrix/export";
    }

    @Test
    void theFileIsNamedForTheProjectAndTheKstDateAndHoldsTheRowsSent() {
        clock.set(Instant.parse("2026-11-23T15:30:00Z"));
        Map<String, Object> body = Map.of(
                "rows", List.of(Map.of("biz", biz, "ba", ba)),
                "gaps", Map.of("BA_WITHOUT_DELIVERABLE", List.of(ba)),
                "filter", Map.of("origin", "신규"));

        var r = loginFresh(uniqueLogin(), Role.VIEWER).post(path(), body);

        assertThat(r.status()).isEqualTo(200);
        assertThat(r.header("Content-Type")).isEqualTo("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        assertThat(r.header("Content-Disposition")).startsWith("attachment;")
                .contains("filename*=UTF-8''" + URLEncoder.encode("신원장_요구사항추적표_20261124.xlsx", StandardCharsets.UTF_8));
        var matrix = read(r.body(), 0);
        assertThat(texts(matrix.get(0)).get(0)).isEqualTo("요구사항추적표 · 2026-11-24 00:30 기준 · 업무: 전체 · 현행 시스템: 전체 · 구분: 신규");
        assertThat(texts(matrix.get(3)).subList(0, 7)).containsExactly("", "REQ-H-1", "현업", "작성중", "REQ-B-1", "BA", "작성중");
        assertThat(texts(read(r.body(), 2).get(2)).get(1)).isEqualTo("REQ-B-1");
    }

    @Test
    void aFilterTheProjectDoesNotHaveIs400AndNothingIsStreamed() {
        var r = admin().post(path(), Map.of("rows", List.of(), "filter", Map.of("bizId", 999_999_999L)));

        assertThat(r.status()).isEqualTo(400);
        assertThat(r.json().path("code").asString()).isEqualTo("INVALID_FILTER");
        assertThat(r.header("Content-Disposition")).isEmpty();
    }

    @Test
    void unknownProjectIs404AndAnonymousIs401() {
        assertThat(admin().post("/api/projects/999999999/trace-matrix/export", Map.of()).status()).isEqualTo(404);
        assertThat(anon().post(path(), Map.of()).status()).isEqualTo(401);
    }
}
