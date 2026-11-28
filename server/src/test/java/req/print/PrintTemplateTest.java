package req.print;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;

/** 문서로 보기's print template: everyone reads it, the project's settings change it, and its logo is the project's own picture. */
class PrintTemplateTest extends IntegrationTest {

    /** A 1x1 PNG. */
    private static final byte[] PNG = HexFormat.of().parseHex(
            "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005000201"
                    + "e5272ade0000000049454e44ae426082");

    @Autowired ProjectService projects;

    private long p;

    @BeforeEach
    void project() {
        p = projects.createProject("P" + UUID.randomUUID().toString().substring(0, 8), "인쇄 양식", null);
    }

    private String read() {
        return "/api/projects/" + p + "/print-template";
    }

    private String write() {
        return "/api/admin/projects/" + p + "/print-template";
    }

    private static Map<String, Object> body(String title, String company, String header, String footer, Long logoId) {
        Map<String, Object> m = new HashMap<>();
        m.put("titleFormat", title);
        m.put("company", company);
        m.put("header", header);
        m.put("footer", footer);
        m.put("logoId", logoId);
        return m;
    }

    @Test
    void aNewProjectPrintsWithTheDefaults_the관리자SetsItsOwn_andEveryoneReadsIt() {
        TestResponse fresh = user(Role.VIEWER).get(read());
        assertThat(fresh.status()).isEqualTo(200);
        assertThat(fresh.json().path("titleFormat").asString()).isEqualTo("{프로젝트} {목록} 정의서");
        assertThat(fresh.json().path("company").asString()).isEmpty();
        assertThat(fresh.json().path("logo").isNull()).isTrue();

        TestResponse saved = admin().put(write(), body("{목록} 정의서\n({업무})", " OO증권 IT기획부 ", "대외비\t{기준선}", "‮꼬리말", null));
        assertThat(saved.status()).isEqualTo(200);
        TestResponse r = user(Role.BUSINESS).get(read());
        assertThat(r.json().path("titleFormat").asString()).as("one plain line").isEqualTo("{목록} 정의서 ({업무})");
        assertThat(r.json().path("company").asString()).isEqualTo("OO증권 IT기획부");
        assertThat(r.json().path("header").asString()).isEqualTo("대외비 {기준선}");
        assertThat(r.json().path("footer").asString()).as("no format characters").isEqualTo("꼬리말");
        assertThat(r.json().path("updatedAt").isNull()).isFalse();
    }

    @Test
    void onlyTheProjectsSettingsChangeIt() {
        for (Role role : new Role[] {Role.PM, Role.BA, Role.VIEWER}) {
            TestSession s = user(role);
            assertThat(s.put(write(), body("x", "", "", "", null)).status()).as(role.name()).isEqualTo(403);
            assertThat(s.upload(write() + "/logo", "file", "logo.png", PNG).status()).as(role.name()).isEqualTo(403);
        }
        assertThat(user(Role.VIEWER).get(read()).json().path("titleFormat").asString()).isEqualTo("{프로젝트} {목록} 정의서");
    }

    @Test
    void aBlankTitle_aFieldTooLong_andAnotherProjectsLogoAreRefused() {
        TestSession admin = admin();
        assertThat(admin.put(write(), body("  ", "", "", "", null)).json().path("code").asString()).isEqualTo("BLANK_TITLE");
        TestResponse tooLong = admin.put(write(), body("제목", "가".repeat(201), "", "", null));
        assertThat(tooLong.status()).isEqualTo(400);
        assertThat(tooLong.json().path("code").asString()).isEqualTo("TOO_LONG");
        assertThat(tooLong.json().path("message").asString()).startsWith("회사·부서는 200자까지");
        assertThat(admin.put(write(), body("제목", "가".repeat(200), "", "", null)).status()).isEqualTo(200);

        long other = projects.createProject("Q" + UUID.randomUUID().toString().substring(0, 8), "다른 프로젝트", null);
        long theirs = admin.upload("/api/admin/projects/" + other + "/print-template/logo", "file", "logo.png", PNG)
                .json().path("logo").path("id").asLong();
        TestResponse stolen = admin.put(write(), body("제목", "", "", "", theirs));
        assertThat(stolen.status()).isEqualTo(400);
        assertThat(stolen.json().path("code").asString()).isEqualTo("UNKNOWN_LOGO");
        assertThat(admin.get("/api/projects/0/print-template").status()).isEqualTo(404);
    }

    @Test
    void aPictureBecomesTheLogoAtOnce_everyoneOpensIt_andOnlyTheTemplateTakesItAway() {
        TestSession admin = admin();
        admin.put(write(), body("요구사항정의서", "IT기획부", "", "", null));
        TestResponse notPicture = admin.upload(write() + "/logo", "file", "logo.svg", "<svg/>".getBytes(StandardCharsets.UTF_8));
        assertThat(notPicture.status()).isEqualTo(400);
        assertThat(notPicture.json().path("code").asString()).isEqualTo("NOT_A_PICTURE");

        TestResponse up = admin.upload(write() + "/logo", "file", "회사 로고.png", PNG);
        assertThat(up.status()).isEqualTo(200);
        long logo = up.json().path("logo").path("id").asLong();
        assertThat(up.json().path("logo").path("fileName").asString()).isEqualTo("회사 로고.png");
        assertThat(up.json().path("company").asString()).as("the rest kept").isEqualTo("IT기획부");

        TestSession viewer = user(Role.VIEWER);
        TestResponse file = viewer.get("/api/attachments/" + logo);
        assertThat(file.status()).isEqualTo(200);
        assertThat(file.header("Content-Type")).isEqualTo("image/png");
        assertThat(file.body()).isEqualTo(PNG);
        assertThat(jdbc.sql("select count(*) from attachment where id = ? and item_id is null and comment_id is null").param(logo)
                .query(Long.class).single()).as("a file of the project itself").isEqualTo(1);

        TestResponse removed = admin.delete("/api/attachments/" + logo, Map.of());
        assertThat(removed.status()).isEqualTo(400);
        assertThat(removed.json().path("code").asString()).isEqualTo("PROJECT_FILE");

        assertThat(admin.put(write(), body("요구사항정의서", "IT기획부", "", "", logo)).status()).as("kept as it is").isEqualTo(200);
        assertThat(admin.put(write(), body("요구사항정의서", "IT기획부", "", "", null)).status()).isEqualTo(200);
        assertThat(viewer.get(read()).json().path("logo").isNull()).isTrue();
    }
}
