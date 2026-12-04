package req.project;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.auth.Role;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

class ProjectAdminTest extends IntegrationTest {

    private long bootstrapId(TestSession s) {
        for (JsonNode p : s.get("/api/projects").json()) if (p.path("code").asString().equals("SWJ")) return p.path("id").asLong();
        throw new AssertionError("no SWJ");
    }

    private static java.util.List<String> hiddenTypes(TestSession s, long project) {
        for (JsonNode p : s.get("/api/projects").json()) {
            if (p.path("id").asLong() == project) {
                java.util.List<String> out = new java.util.ArrayList<>();
                p.path("hiddenTypes").forEach(t -> out.add(t.asString()));
                return out;
            }
        }
        throw new AssertionError("no project " + project);
    }

    @Test
    void a관리자HidesTheListsAPilotDoesNotUse_everyoneReadsThem_andTheFlowsListsStay() {
        TestSession admin = admin();
        long p = bootstrapId(admin);
        String path = "/api/admin/projects/" + p + "/hidden-types";
        try {
            assertThat(admin.put(path, java.util.Map.of("types", java.util.List.of("UNIT_TEST", "INTERFACE"))).status()).isEqualTo(200);
            assertThat(hiddenTypes(user(Role.VIEWER), p)).containsExactly("INTERFACE", "UNIT_TEST");
            assertThat(user(Role.BA).put(path, java.util.Map.of("types", java.util.List.of())).status()).isEqualTo(403);
            for (String kept : java.util.List.of("BIZ_REQ", "BA_REQ", "SCREEN_IO", "NO_SUCH_TYPE")) {
                assertThat(admin.put(path, java.util.Map.of("types", java.util.List.of(kept))).status()).as(kept).isEqualTo(400);
            }
            assertThat(hiddenTypes(admin, p)).containsExactly("INTERFACE", "UNIT_TEST");
        } finally {
            admin.put(path, java.util.Map.of("types", java.util.List.of()));
        }
        assertThat(hiddenTypes(admin, p)).isEmpty();
    }

    @Test
    void bootstrapProjectExists() {
        TestResponse r = user(Role.VIEWER).get("/api/projects");
        assertThat(r.status()).isEqualTo(200);
        boolean found = false;
        for (JsonNode p : r.json()) if (p.path("code").asString().equals("SWJ") && p.path("name").asString().equals("신원장")) found = true;
        assertThat(found).isTrue();
    }

    @Test
    void aNewAccountAndIts업무AreOneStep_aRefused업무LeavesNoAccount() {
        TestSession admin = admin();
        long p = bootstrapId(admin);
        String code = "N" + uniqueLogin().substring(1, 8);
        long bizId = admin.post("/api/admin/projects/" + p + "/biz", Map.of("code", code, "name", "새 계정 업무")).json().path("id").asLong();

        String login = uniqueLogin();
        TestResponse made = admin.post("/api/admin/users", Map.of("login", login, "role", "BA", "bizIds", List.of(bizId)));
        assertThat(made.status()).isEqualTo(200);
        long userId = made.json().path("id").asLong();
        assertThat(admin.get("/api/admin/projects/" + p + "/user-biz").json().path(String.valueOf(userId)).valueStream().map(JsonNode::asLong).toList())
                .containsExactly(bizId);

        String refused = uniqueLogin();
        TestResponse bad = admin.post("/api/admin/users", Map.of("login", refused, "role", "BA", "bizIds", List.of(bizId, -1L)));
        assertThat(bad.status()).isEqualTo(400);
        assertThat(bad.json().path("code").asString()).isEqualTo("UNKNOWN_BIZ");
        assertThat(jdbc.sql("select count(*) from app_user where login = ?").param(refused).query(Long.class).single()).as("no account half made").isZero();
    }

    @Test
    void adminCreatesBizAndAssignsUser() {
        TestSession admin = admin();
        long p = bootstrapId(admin);
        String code = "B" + uniqueLogin().substring(1, 8);
        TestResponse created = admin.post("/api/admin/projects/" + p + "/biz", Map.of("code", code, "name", "테스트업무"));
        assertThat(created.status()).isEqualTo(200);
        long bizId = created.json().path("id").asLong();

        String login = uniqueLogin();
        TestSession u = loginFresh(login, Role.BA);
        assertThat(u.get("/api/auth/me").json().path("bizIds")).isEmpty();
        long userId = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();

        assertThat(putBiz(admin, userId, List.of(bizId)).status()).isEqualTo(200);
        JsonNode ids = u.get("/api/auth/me").json().path("bizIds");
        assertThat(ids).hasSize(1);
        assertThat(ids.get(0).asLong()).isEqualTo(bizId);
        assertThat(admin.get("/api/admin/projects/" + p + "/biz").json().toString()).contains(code);
    }

    private TestResponse putBiz(TestSession admin, long userId, List<Long> ids) {
        return admin.put("/api/admin/users/" + userId + "/biz", Map.of("bizIds", ids));
    }

    @Test
    void bulkUserBizReturnsAllAssignments() {
        TestSession admin = admin();
        long p = bootstrapId(admin);
        String code = "U" + uniqueLogin().substring(1, 8);
        long bizId = admin.post("/api/admin/projects/" + p + "/biz", Map.of("code", code, "name", "a")).json().path("id").asLong();
        String l1 = uniqueLogin(), l2 = uniqueLogin();
        createUser(l1, Role.BA);
        createUser(l2, Role.DEV);
        long u1 = jdbc.sql("select id from app_user where login = ?").param(l1).query(Long.class).single();
        long u2 = jdbc.sql("select id from app_user where login = ?").param(l2).query(Long.class).single();
        assertThat(putBiz(admin, u1, List.of(bizId)).status()).isEqualTo(200);
        assertThat(putBiz(admin, u2, List.of(bizId)).status()).isEqualTo(200);
        TestResponse r = admin.get("/api/admin/projects/" + p + "/user-biz");
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path(String.valueOf(u1)).get(0).asLong()).isEqualTo(bizId);
        assertThat(r.json().path(String.valueOf(u2)).get(0).asLong()).isEqualTo(bizId);
        assertThat(user(Role.BA).get("/api/admin/projects/" + p + "/user-biz").status()).isEqualTo(403);
    }

    @Test
    void duplicateBizCodeIsRejected() {
        TestSession admin = admin();
        long p = bootstrapId(admin);
        String code = "D" + uniqueLogin().substring(1, 8);
        assertThat(admin.post("/api/admin/projects/" + p + "/biz", Map.of("code", code, "name", "a")).status()).isEqualTo(200);
        TestResponse dup = admin.post("/api/admin/projects/" + p + "/biz", Map.of("code", code, "name", "b"));
        assertThat(dup.status()).isEqualTo(409);
        assertThat(dup.json().path("code").asString()).isEqualTo("DUPLICATE_CODE");
    }

    @Test
    void bizCanBeRenamedAndDeactivated() {
        TestSession admin = admin();
        long p = bootstrapId(admin);
        String code = "R" + uniqueLogin().substring(1, 8);
        long id = admin.post("/api/admin/projects/" + p + "/biz", Map.of("code", code, "name", "a")).json().path("id").asLong();
        TestResponse r = admin.patch("/api/admin/projects/" + p + "/biz/" + id, Map.of("name", "새이름", "active", false));
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path("name").asString()).isEqualTo("새이름");
        assertThat(r.json().path("active").asBoolean()).isFalse();
    }

    @Test
    void everyUserSeesOnlyActiveBiz() {
        TestSession admin = admin();
        long p = bootstrapId(admin);
        String code = "A" + uniqueLogin().substring(1, 8);
        long id = admin.post("/api/admin/projects/" + p + "/biz", Map.of("code", code, "name", "a")).json().path("id").asLong();
        TestSession viewer = user(Role.VIEWER);
        assertThat(viewer.get("/api/projects/" + p + "/biz").json().toString()).contains(code);
        admin.patch("/api/admin/projects/" + p + "/biz/" + id, Map.of("active", false));
        assertThat(viewer.get("/api/projects/" + p + "/biz").json().toString()).doesNotContain(code);
    }

    @Test
    void systemsCanBeCreatedAndListed() {
        TestSession admin = admin();
        long p = bootstrapId(admin);
        String name = "SYS" + uniqueLogin().substring(1, 8);
        assertThat(admin.post("/api/admin/projects/" + p + "/systems", Map.of("name", name)).status()).isEqualTo(200);
        assertThat(admin.get("/api/admin/projects/" + p + "/systems").json().toString()).contains(name);
        assertThat(admin.post("/api/admin/projects/" + p + "/systems", Map.of("name", name)).status()).isEqualTo(409);
    }

    @Test
    void everySignedInUserListsTheProjectSystems() {
        TestSession admin = admin();
        long p = bootstrapId(admin);
        String name = "SYS" + uniqueLogin().substring(1, 8);
        long id = admin.post("/api/admin/projects/" + p + "/systems", Map.of("name", name)).json().path("id").asLong();
        TestResponse r = user(Role.VIEWER).get("/api/projects/" + p + "/systems");
        assertThat(r.status()).isEqualTo(200);
        JsonNode found = null;
        for (JsonNode s : r.json()) if (s.path("id").asLong() == id) found = s;
        assertThat(found).isNotNull();
        assertThat(found.path("name").asString()).isEqualTo(name);
        assertThat(found.path("sortKey").asString()).isNotEmpty();
        assertThat(anon().get("/api/projects/" + p + "/systems").status()).isEqualTo(401);
    }

    @Test
    void noRoleWithoutAddBizCreatesBiz() {
        for (Role role : List.of(Role.DEV, Role.BUSINESS, Role.VIEWER)) {
            TestSession s = user(role);
            long p = bootstrapId(s);
            assertThat(s.post("/api/admin/projects/" + p + "/biz", Map.of("code", "X1", "name", "x")).status()).as("%s", role).isEqualTo(403);
            assertThat(s.get("/api/admin/projects/" + p + "/biz").status()).as("%s", role).isEqualTo(403);
        }
    }

    @Test
    void userHelperAssignsBizCodes() {
        TestSession u = user(Role.BA, "ZZ" + uniqueLogin().substring(1, 5));
        assertThat(u.get("/api/auth/me").json().path("bizIds")).hasSize(1);
    }

    @Test
    void adminCreatesProjectAndDuplicateCodeConflicts() {
        TestSession admin = admin();
        String code = "P" + uniqueLogin().substring(1, 8);
        TestResponse r = admin.post("/api/admin/projects", Map.of("code", code, "name", "새 프로젝트"));
        assertThat(r.status()).isEqualTo(200);
        assertThat(admin.post("/api/admin/projects", Map.of("code", code, "name", "x")).status()).isEqualTo(409);
    }

    @Test
    void metaListsSixteenItemTypesWithLabels() {
        TestResponse r = user(Role.VIEWER).get("/api/meta");
        assertThat(r.status()).isEqualTo(200);
        JsonNode types = r.json().path("itemTypes");
        assertThat(types).hasSize(16);
        boolean screen = false, io = false;
        for (JsonNode t : types) {
            if (t.path("code").asString().equals("SCREEN") && t.path("label").asString().equals("화면") && t.path("parent").isNull()) screen = true;
            if (t.path("code").asString().equals("SCREEN_IO") && t.path("parent").asString().equals("SCREEN")) io = true;
        }
        assertThat(screen).isTrue();
        assertThat(io).isTrue();
        assertThat(r.json().path("linkTypes")).hasSize(11);
        assertThat(r.json().path("roles")).hasSize(6);
        assertThat(r.json().path("fieldTypes")).hasSize(10);
        assertThat(r.json().path("build").asString()).isNotEmpty();
    }

    @Test
    void malformedPathVariableIsBadRequest() {
        TestResponse r = admin().patch("/api/admin/users/abc", Map.of("active", true));
        assertThat(r.status()).isEqualTo(400);
        assertThat(r.json().path("code").asString()).isEqualTo("INVALID_REQUEST");
    }
}
