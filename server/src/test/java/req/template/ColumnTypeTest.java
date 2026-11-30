package req.template;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;

/** A column's type changes in the grid only where every value stays: 짧은 글 to 긴 글, 선택 to 다중 선택. */
class ColumnTypeTest extends IntegrationTest {

    @Autowired ProjectService projects;

    private long p;

    @BeforeEach
    void project() {
        p = projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "열 유형", null);
    }

    private long biz(String code) {
        return jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(code).query(Long.class).single();
    }

    @Test
    void aChoiceBecomesAListOfIt_andATypeThatLosesValuesIsRefused() {
        TestSession admin = admin();
        admin.post("/api/admin/projects/" + p + "/biz/tree", Map.of("nodes", List.of(
                Map.of("name", "증거금", "children", List.of(Map.of("name", "통합증거금", "children", List.of()))))));
        long top = biz("B01");
        String fields = "/api/projects/" + p + "/templates/BA_REQ/biz-fields";
        TestResponse added = admin.post(fields + "?biz=" + top, Map.of("label", "구분", "type", "SELECT", "options", Map.of("choices", List.of("가", "나"))));
        String key = added.json().path("key").asString();
        TestResponse made = admin.post("/api/projects/" + p + "/batch", Map.of("creates", List.of(
                Map.of("type", "BA_REQ", "values", Map.of("name", "명세", "biz", biz("B01-01"), "fields." + key, "가")))));
        long item = made.json().path("createdIds").get(0).asLong();

        TestResponse refused = admin.post(fields + "/" + key + "/type?biz=" + top, Map.of("fieldType", "NUMBER"));
        assertThat(refused.status()).isEqualTo(400);
        assertThat(refused.json().path("message").asString()).contains("다중 선택으로만");

        TestResponse changed = admin.post(fields + "/" + key + "/type?biz=" + top, Map.of("fieldType", "MULTI_SELECT"));
        assertThat(changed.status()).as("%s", changed.json()).isEqualTo(200);
        assertThat(changed.json().path("options").path("choices").valueStream().map(c -> c.asString()).toList()).containsExactly("가", "나");
        assertThat(admin.get("/api/items/" + item).json().path("fields").path(key).valueStream().map(c -> c.asString()).toList())
                .containsExactly("가");
    }
}
