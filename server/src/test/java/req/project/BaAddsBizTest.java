package req.project;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** A BA makes a 업무 and works in it at once, renames only their own, and gains no other power of 관리. */
class BaAddsBizTest extends IntegrationTest {

    @Autowired ProjectService projects;

    private long p;

    @BeforeEach
    void project() {
        p = projects.createProject("B" + UUID.randomUUID().toString().substring(0, 8), "BA 업무", null);
    }

    private static String code() {
        return "B" + UUID.randomUUID().toString().substring(0, 7);
    }

    private static List<Long> bizIds(TestSession s) {
        return s.get("/api/auth/me").json().path("bizIds").valueStream().map(JsonNode::asLong).toList();
    }

    @Test
    void aBaMakesA업무_isAssignedToItAtOnce_andWritesABa요구사항InIt() {
        TestSession ba = user(Role.BA);
        assertThat(bizIds(ba)).isEmpty();

        TestResponse made = ba.post("/api/admin/projects/" + p + "/biz", Map.of("code", code(), "name", "BA가 만든 업무"));
        assertThat(made.status()).as("%s", made.json()).isEqualTo(200);
        long biz = made.json().path("id").asLong();
        assertThat(bizIds(ba)).as("the same session, no new sign-in").containsExactly(biz);
        assertThat(ba.get("/api/admin/projects/" + p + "/biz").json().toString()).contains("BA가 만든 업무");

        TestResponse req = ba.post("/api/projects/" + p + "/batch",
                Map.of("creates", List.of(Map.of("type", "BA_REQ", "values", Map.of("name", "BA 요구사항", "biz", biz)))));
        assertThat(req.status()).isEqualTo(200);
        assertThat(req.json().path("rejected")).as("%s", req.json()).isEmpty();
        long item = req.json().path("createdIds").get(0).asLong();
        assertThat(jdbc.sql("select biz_id from item where id = ?").param(item).query(Long.class).single()).isEqualTo(biz);

        TestResponse renamed = ba.patch("/api/admin/projects/" + p + "/biz/" + biz, Map.of("name", "BA가 고친 이름"));
        assertThat(renamed.status()).as("%s", renamed.json()).isEqualTo(200);
        assertThat(renamed.json().path("name").asString()).isEqualTo("BA가 고친 이름");
    }

    @Test
    void aBaKeepsThe업무TheyHad() {
        TestSession ba = user(Role.BA, "BK" + UUID.randomUUID().toString().substring(0, 6));
        List<Long> had = bizIds(ba);
        long biz = ba.post("/api/admin/projects/" + p + "/biz", Map.of("code", code(), "name", "둘째 업무")).json().path("id").asLong();
        assertThat(bizIds(ba)).containsAll(had).contains(biz).hasSize(had.size() + 1);
    }

    @Test
    void aBaRenamesNo업무TheyAreNotIn_andNever사용여부() {
        long other = projects.createBiz(p, code(), "남의 업무").id();
        TestSession ba = user(Role.BA);
        TestResponse r = ba.patch("/api/admin/projects/" + p + "/biz/" + other, Map.of("name", "바꿈"));
        assertThat(r.status()).isEqualTo(403);
        assertThat(r.json().path("code").asString()).isEqualTo("NOT_YOUR_BIZ");
        assertThat(jdbc.sql("select name from biz where id = ?").param(other).query(String.class).single()).isEqualTo("남의 업무");

        long own = ba.post("/api/admin/projects/" + p + "/biz", Map.of("code", code(), "name", "내 업무")).json().path("id").asLong();
        assertThat(ba.patch("/api/admin/projects/" + p + "/biz/" + own, Map.of("active", false)).status()).isEqualTo(403);
        assertThat(jdbc.sql("select active from biz where id = ?").param(own).query(Boolean.class).single()).isTrue();
    }

    @Test
    void aPmOrAdminRenamesAny업무_andIsNotAssignedToOneTheyMake() {
        long other = projects.createBiz(p, code(), "어느 업무").id();
        for (TestSession s : List.of(admin(), user(Role.PM))) {
            List<Long> had = bizIds(s);
            assertThat(s.patch("/api/admin/projects/" + p + "/biz/" + other, Map.of("name", "새 이름")).status()).isEqualTo(200);
            assertThat(s.post("/api/admin/projects/" + p + "/biz", Map.of("code", code(), "name", "등록한 팀")).status()).isEqualTo(200);
            assertThat(bizIds(s)).isEqualTo(had);
        }
    }

    @Test
    void aBaStillReachesNoAccountsTemplatesOrOtherAdminPages() {
        long biz = projects.createBiz(p, code(), "템플릿 업무").id();
        TestSession ba = user(Role.BA);
        String templates = "/api/admin/projects/" + p + "/templates/SCREEN";
        long someone = jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
        List<TestResponse> refused = List.of(
                ba.get("/api/admin/users"),
                ba.post("/api/admin/users", Map.of("login", uniqueLogin(), "role", "BA")),
                ba.patch("/api/admin/users/" + someone, Map.of("active", false)),
                ba.put("/api/admin/users/" + someone + "/biz", Map.of("bizIds", List.of(biz))),
                ba.get(templates + "/overrides?biz=" + biz),
                ba.put(templates + "/hidden", Map.of("bizId", biz, "keys", List.of("job_no"))),
                ba.post(templates + "/fields", Map.of("label", "BA 칸", "type", "TEXT", "required", false, "bizId", biz)),
                ba.get("/api/admin/projects/" + p + "/template-copies?target=" + biz),
                ba.get("/api/admin/projects/" + p + "/user-biz"),
                ba.get("/api/admin/projects/" + p + "/systems"),
                ba.post("/api/admin/projects/" + p + "/systems", Map.of("name", "BA 시스템")),
                ba.get("/api/admin/projects/" + p + "/usage"),
                ba.get("/api/admin/feedback"));
        for (TestResponse r : refused) assertThat(r.status()).as("%s", r.json()).isEqualTo(403);
    }

    @Test
    void aPmStillManagesABaAccountAsBefore() {
        String login = uniqueLogin();
        createUser(login, Role.BA);
        long ba = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        TestSession pm = user(Role.PM);
        long biz = projects.createBiz(p, code(), "PM이 준 업무").id();
        assertThat(pm.put("/api/admin/users/" + ba + "/biz", Map.of("bizIds", List.of(biz))).status()).isEqualTo(200);
        assertThat(pm.post("/api/admin/users/" + ba + "/reset-password", Map.of()).status()).isEqualTo(200);
        assertThat(pm.patch("/api/admin/users/" + ba, Map.of("active", false)).status()).isEqualTo(200);
        assertThat(pm.patch("/api/admin/users/" + ba, Map.of("role", "PM")).status()).as("still a 관리자's step").isEqualTo(403);
        assertThat(pm.post("/api/admin/users", Map.of("login", uniqueLogin(), "role", "BA")).status()).isEqualTo(200);
    }

    @Test
    void noOtherRoleMakesA업무() {
        for (Role role : List.of(Role.DEV, Role.BUSINESS, Role.VIEWER)) {
            TestResponse r = user(role).post("/api/admin/projects/" + p + "/biz", Map.of("code", code(), "name", "x"));
            assertThat(r.status()).as("%s", role).isEqualTo(403);
        }
        assertThat(jdbc.sql("select count(*) from biz where project_id = ?").param(p).query(Long.class).single()).isZero();
    }
}
