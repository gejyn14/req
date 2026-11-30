package req.auth;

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
import tools.jackson.databind.JsonNode;

/**
 * F46: a PM registers teams, reads every report and takes 기준선 without a 관리자's power to change what others wrote or
 * what only a 관리자 decides.
 */
class PmRoleTest extends IntegrationTest {

    @Autowired ProjectService projects;

    private long p;
    private long biz;
    private String bizCode;

    @BeforeEach
    void project() {
        p = projects.createProject("K" + UUID.randomUUID().toString().substring(0, 8), "PM", null);
        bizCode = "K5" + UUID.randomUUID().toString().substring(0, 6);
        biz = projects.createBiz(p, bizCode, "K5 업무").id();
    }

    private record Made(long id, String login, TestSession session) {}

    /** A new account of the role, made by a 관리자, its first password change done, signed in. */
    private Made account(String role) {
        String login = uniqueLogin();
        TestResponse r = admin().post("/api/admin/users", Map.of("login", login, "displayName", "이름 " + login, "department", "PM팀", "role", role));
        assertThat(r.status()).as("a 관리자 makes a %s account: %s", role, r.json()).isEqualTo(200);
        String temp = r.json().path("tempPassword").asString();
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", login, "password", temp)).status()).isEqualTo(200);
        assertThat(s.post("/api/auth/password", Map.of("current", temp, "next", PW)).status()).isEqualTo(200);
        s.post("/api/auth/logout", Map.of());
        TestSession signed = anon();
        assertThat(signed.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
        return new Made(r.json().path("id").asLong(), login, signed);
    }

    private long adminId() {
        return jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
    }

    @Test
    void pmHoldsUsageBaselinesAndTeamRegistrationOnly() {
        JsonNode me = account("PM").session().get("/api/auth/me").json();
        assertThat(me.path("role").asString()).isEqualTo("PM");
        assertThat(me.path("roleLabel").asString()).isEqualTo("PM");
        assertThat(me.path("capabilities").valueStream().map(JsonNode::asString).toList())
                .containsExactlyInAnyOrder("USAGE", "TAKE_BASELINE", "ADD_BIZ", "REGISTER_TEAM");
        assertThat(admin().get("/api/auth/me").json().path("capabilities").size()).as("a 관리자 holds every power").isEqualTo(8);
        assertThat(user(Role.VIEWER).get("/api/auth/me").json().path("capabilities")).isEmpty();
    }

    @Test
    void pmEditsNoItemEvenInAnAssignedBiz() {
        Made pm = account("PM");
        assertThat(admin().put("/api/admin/users/" + pm.id() + "/biz", Map.of("bizIds", List.of(biz))).status()).isEqualTo(200);
        TestResponse made = admin().post("/api/projects/" + p + "/batch",
                Map.of("creates", List.of(Map.of("type", "SCREEN", "values", Map.of("name", "K5 화면", "biz", biz)))));
        long screen = made.json().path("createdIds").get(0).asLong();

        TestResponse edit = pm.session().post("/api/projects/" + p + "/batch",
                Map.of("edits", List.of(Map.of("itemId", screen, "field", "name", "value", "PM이 고친 이름"))));
        assertThat(edit.json().path("rejected")).as("a PM's edit is refused: %s", edit.json()).hasSize(1);
        TestResponse create = pm.session().post("/api/projects/" + p + "/batch",
                Map.of("creates", List.of(Map.of("type", "SCREEN", "values", Map.of("name", "PM 화면", "biz", biz)))));
        assertThat(create.json().path("rejected")).as("a PM's new row is refused: %s", create.json()).hasSize(1);
        assertThat(jdbc.sql("select name from item where id = ?").param(screen).query(String.class).single()).isEqualTo("K5 화면");
    }

    @Test
    void pmTakesABaselineAndDeletesNone() {
        TestSession pm = account("PM").session();
        TestResponse taken = pm.post("/api/projects/" + p + "/baselines", Map.of("name", "K5 현행 확정"));
        assertThat(taken.status()).as("%s", taken.json()).isEqualTo(200);
        long baseline = taken.json().path("id").asLong();
        assertThat(pm.delete("/api/projects/" + p + "/baselines/" + baseline, Map.of()).status()).isEqualTo(403);
        assertThat(pm.post("/api/projects/" + p + "/baseline-stages", Map.of("name", "PM 단계")).status()).isEqualTo(403);
        assertThat(user(Role.BA).post("/api/projects/" + p + "/baselines", Map.of("name", "BA 기준선")).status()).isEqualTo(403);
    }

    @Test
    void pmRegistersATeamOfOrdinaryAccounts() {
        TestSession pm = account("PM").session();
        String code = "K5" + UUID.randomUUID().toString().substring(0, 6);
        TestResponse newBiz = pm.post("/api/admin/projects/" + p + "/biz", Map.of("code", code, "name", "K5 신규팀"));
        assertThat(newBiz.status()).as("%s", newBiz.json()).isEqualTo(200);
        long teamBiz = newBiz.json().path("id").asLong();
        assertThat(pm.patch("/api/admin/projects/" + p + "/biz/" + teamBiz, Map.of("name", "K5 신규팀 이름")).status()).isEqualTo(200);

        String ba = uniqueLogin();
        TestResponse made = pm.post("/api/admin/users", Map.of("login", ba, "displayName", "새 BA", "role", "BA"));
        assertThat(made.status()).as("%s", made.json()).isEqualTo(200);
        long baId = made.json().path("id").asLong();
        assertThat(pm.put("/api/admin/users/" + baId + "/biz", Map.of("bizIds", List.of(teamBiz))).status()).isEqualTo(200);
        assertThat(pm.patch("/api/admin/users/" + baId, Map.of("role", "DEV")).status()).isEqualTo(200);
        assertThat(pm.post("/api/admin/users/" + baId + "/reset-password", Map.of()).status()).isEqualTo(200);
        assertThat(pm.get("/api/admin/projects/" + p + "/user-biz").status()).isEqualTo(200);
    }

    @Test
    void pmNeverMakesOrTouchesAStaffAccount() {
        TestSession pm = account("PM").session();
        assertThat(pm.post("/api/admin/users", Map.of("login", uniqueLogin(), "role", "ADMIN")).status()).isEqualTo(403);
        assertThat(pm.post("/api/admin/users", Map.of("login", uniqueLogin(), "role", "PM")).status()).isEqualTo(403);

        Made ba = account("BA");
        assertThat(pm.patch("/api/admin/users/" + ba.id(), Map.of("role", "ADMIN")).status()).isEqualTo(403);
        assertThat(pm.patch("/api/admin/users/" + ba.id(), Map.of("role", "PM")).status()).isEqualTo(403);
        assertThat(jdbc.sql("select role from app_user where id = ?").param(ba.id()).query(String.class).single()).isEqualTo("BA");

        Made other = account("PM");
        long admin = adminId();
        for (long staff : List.of(admin, other.id())) {
            assertThat(pm.patch("/api/admin/users/" + staff, Map.of("role", "BA")).status()).isEqualTo(403);
            assertThat(pm.patch("/api/admin/users/" + staff, Map.of("active", false)).status()).isEqualTo(403);
            assertThat(pm.post("/api/admin/users/" + staff + "/reset-password", Map.of()).status()).isEqualTo(403);
            assertThat(pm.put("/api/admin/users/" + staff + "/biz", Map.of("bizIds", List.of(biz))).status()).isEqualTo(403);
        }
        assertThat(jdbc.sql("select role from app_user where id = ?").param(admin).query(String.class).single()).isEqualTo("ADMIN");
        assertThat(admin().patch("/api/admin/users/" + other.id(), Map.of("role", "BA")).status()).as("a 관리자 still may").isEqualTo(200);
    }

    @Test
    void pmLeavesProjectSettingsToTheAdmin() {
        TestSession pm = account("PM").session();
        assertThat(pm.patch("/api/admin/projects/" + p + "/biz/" + biz, Map.of("active", false)).status()).isEqualTo(403);
        assertThat(pm.post("/api/admin/projects/" + p + "/systems", Map.of("name", "K5 시스템")).status()).isEqualTo(403);
        assertThat(pm.post("/api/admin/projects", Map.of("code", "K" + UUID.randomUUID().toString().substring(0, 6), "name", "x")).status())
                .isEqualTo(403);
        assertThat(pm.get("/api/admin/feedback").status()).isEqualTo(403);
        assertThat(pm.get("/api/admin/projects/" + p + "/usage").status()).isEqualTo(200);
    }

    @Test
    void pmSetsATeamsTemplateButNotTheProjectWideOne() {
        TestSession pm = account("PM").session();
        String base = "/api/admin/projects/" + p + "/templates/SCREEN";
        assertThat(pm.get(base + "/overrides?biz=" + biz).status()).isEqualTo(200);
        assertThat(pm.put(base + "/hidden", Map.of("bizId", biz, "keys", List.of("job_no"))).status()).isEqualTo(200);
        TestResponse bizField = pm.post(base + "/fields", Map.of("label", "관련 규정", "type", "TEXT", "required", true, "bizId", biz));
        assertThat(bizField.status()).as("%s", bizField.json()).isEqualTo(200);
        String key = bizField.json().path("key").asString();
        assertThat(pm.patch(base + "/fields/" + key, Map.of("label", "관련 규정 문서", "required", false)).status()).isEqualTo(200);
        assertThat(pm.delete(base + "/fields/" + key, Map.of()).status()).isEqualTo(200);

        assertThat(pm.post(base + "/fields", Map.of("label", "공통 칸", "type", "TEXT", "required", false)).status()).isEqualTo(403);
        assertThat(pm.patch(base + "/fields/menu_path", Map.of("label", "메뉴 위치", "required", true)).status()).isEqualTo(403);
        assertThat(pm.put("/api/admin/projects/" + p + "/templates/PROGRAM/statuses", Map.of("statuses", List.of("a", "b"))).status())
                .isEqualTo(403);
        assertThat(pm.put(base + "/order", Map.of("keys", List.of())).status()).isEqualTo(403);
    }

    @Test
    void aPmIsNeverAskedToConfirm() {
        Made pm = account("PM");
        Made ba = account("BA");
        String token = pm.login().substring(1, 9);
        assertThat(ba.session().get("/api/users?q=" + token).json().toString()).as("found by name").contains(pm.login());
        assertThat(ba.session().get("/api/users?q=" + token + "&ask=true").json().toString()).as("never a 확인요청 recipient")
                .doesNotContain(pm.login());
    }
}
