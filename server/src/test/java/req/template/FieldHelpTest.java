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
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** 칸 설명: one caption per template field, edited in 템플릿 관리, carried by a template copy. */
class FieldHelpTest extends IntegrationTest {

    @Autowired ProjectService projects;

    private long p;
    private TestSession admin;

    @BeforeEach
    void project() {
        p = projects.createProject("H" + UUID.randomUUID().toString().substring(0, 8), "설명", null);
        admin = admin();
    }

    private String url(String type) {
        return "/api/admin/projects/" + p + "/templates/" + type;
    }

    private JsonNode field(String type, String key) {
        for (JsonNode f : admin.get("/api/projects/" + p + "/templates/" + type).json().path("fields")) {
            if (f.path("key").asString().equals(key)) return f;
        }
        throw new AssertionError("no field " + key);
    }

    @Test
    void aFieldHasNoHelpUntilSomeoneWritesIt_andEveryoneReadsItWithTheTemplate() {
        assertThat(field("SCREEN", "menu_path").path("help").isNull()).isTrue();
        var r = admin.patch(url("SCREEN") + "/fields/menu_path", Map.of("label", "메뉴 경로", "options", Map.of(), "required", false,
                "help", "  화면이 나오는 메뉴를 > 로 이어 씁니다.  "));
        assertThat(r.status()).isEqualTo(200);
        assertThat(field("SCREEN", "menu_path").path("help").asString()).isEqualTo("화면이 나오는 메뉴를 > 로 이어 씁니다.");
        TestSession viewer = user(req.auth.Role.VIEWER);
        JsonNode seen = viewer.get("/api/projects/" + p + "/templates/SCREEN").json();
        boolean found = false;
        for (JsonNode f : seen.path("fields")) found |= f.path("key").asString().equals("menu_path") && f.path("help").asString().startsWith("화면이");
        assertThat(found).isTrue();
    }

    @Test
    void leavingHelpOutKeepsItAndABlankOneClearsIt() {
        admin.patch(url("SCREEN") + "/fields/menu_path", Map.of("label", "메뉴 경로", "options", Map.of(), "required", false, "help", "먼저"));
        admin.patch(url("SCREEN") + "/fields/menu_path", Map.of("label", "메뉴", "options", Map.of(), "required", false));
        assertThat(field("SCREEN", "menu_path").path("help").asString()).isEqualTo("먼저");
        admin.patch(url("SCREEN") + "/fields/menu_path", Map.of("label", "메뉴", "options", Map.of(), "required", false, "help", "  "));
        assertThat(field("SCREEN", "menu_path").path("help").isNull()).isTrue();
    }

    @Test
    void helpOverTwoHundredCharactersIsRefused() {
        var r = admin.patch(url("SCREEN") + "/fields/menu_path", Map.of("label", "메뉴", "options", Map.of(), "required", false,
                "help", "가".repeat(201)));
        assertThat(r.status()).isEqualTo(400);
        assertThat(admin.patch(url("SCREEN") + "/fields/menu_path", Map.of("label", "메뉴", "options", Map.of(), "required", false,
                "help", "가".repeat(200))).status()).isEqualTo(200);
    }

    @Test
    void aNewFieldTakesItsHelp_andATemplateCopyCarriesIt() {
        long source = projects.createBiz(p, "SRC", "업무 3").id();
        long target = projects.createBiz(p, "NEW", "신규팀").id();
        var made = admin.post(url("SCREEN") + "/fields", Map.of("label", "관련 규정", "type", "TEXT", "required", false, "bizId", source,
                "help", "근거가 되는 규정 번호를 씁니다."));
        assertThat(made.status()).isEqualTo(200);
        assertThat(made.json().path("help").asString()).isEqualTo("근거가 되는 규정 번호를 씁니다.");
        var copied = admin.post("/api/admin/projects/" + p + "/template-copies", Map.of("from", source, "to", target, "types", List.of("SCREEN")));
        assertThat(copied.status()).isEqualTo(200);
        JsonNode overrides = admin.get(url("SCREEN") + "/overrides?biz=" + target).json();
        assertThat(overrides.path("added")).hasSize(1);
        assertThat(overrides.path("added").get(0).path("help").asString()).isEqualTo("근거가 되는 규정 번호를 씁니다.");
    }

    @Test
    void aProjectCopiedFromAnotherKeepsTheHelpOfItsFields() {
        admin.patch(url("SCREEN") + "/fields/menu_path", Map.of("label", "메뉴 경로", "options", Map.of(), "required", false, "help", "복사되는 설명"));
        long copy = projects.createProject("K" + UUID.randomUUID().toString().substring(0, 8), "복사", p);
        boolean found = false;
        for (JsonNode f : admin.get("/api/projects/" + copy + "/templates/SCREEN").json().path("fields")) {
            found |= f.path("key").asString().equals("menu_path") && f.path("help").asString().equals("복사되는 설명");
        }
        assertThat(found).isTrue();
    }
}
