package req.feedback;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import req.auth.Role;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

class FeedbackApiTest extends IntegrationTest {

    @AfterEach
    void realTime() {
        clock.set(Instant.now());
    }

    private long project() {
        return jdbc.sql("select min(id) from project").query(Long.class).single();
    }

    private static Map<String, Object> feedback(String body) {
        Map<String, Object> m = new HashMap<>();
        m.put("page", "/lists/BIZ_REQ?item=3");
        m.put("buildId", "b-123");
        m.put("body", body);
        return m;
    }

    private static List<Long> ids(TestResponse list) {
        List<Long> out = new ArrayList<>();
        for (JsonNode f : list.json()) out.add(f.path("id").asLong());
        return out;
    }

    private static JsonNode find(TestResponse list, long id) {
        for (JsonNode f : list.json()) if (f.path("id").asLong() == id) return f;
        throw new AssertionError("feedback " + id + " not listed in " + list.json());
    }

    @Test
    void anyoneSignedInSendsAndAnAdminSeesItNewestFirstWithThePageAndBuild() {
        String login = uniqueLogin();
        TestSession biz = loginFresh(login, Role.BUSINESS);
        Instant sent = Instant.parse("2026-11-25T01:02:03Z");
        clock.set(sent);
        Map<String, Object> body = feedback("저장 버튼이 안 보여요\n두 번째 줄");
        body.put("projectId", project());
        TestResponse first = biz.post("/api/feedback", body);
        assertThat(first.status()).isEqualTo(200);
        long firstId = first.json().path("id").asLong();
        clock.advance(Duration.ofMinutes(1));
        long secondId = user(Role.VIEWER).post("/api/feedback", feedback("조회만 해도 보낼 수 있어요")).json().path("id").asLong();

        TestResponse list = admin().get("/api/admin/feedback?status=NEW");
        assertThat(list.status()).isEqualTo(200);
        List<Long> ids = ids(list);
        assertThat(ids).contains(firstId, secondId);
        assertThat(ids.indexOf(secondId)).as("newest first").isLessThan(ids.indexOf(firstId));
        JsonNode f = find(list, firstId);
        assertThat(f.path("login").asString()).isEqualTo(login);
        assertThat(f.path("displayName").asString()).isEqualTo("이름 " + login);
        assertThat(f.path("role").asString()).isEqualTo("BUSINESS");
        assertThat(f.path("projectId").asLong()).isEqualTo(project());
        assertThat(f.path("page").asString()).isEqualTo("/lists/BIZ_REQ?item=3");
        assertThat(f.path("buildId").asString()).isEqualTo("b-123");
        assertThat(f.path("body").asString()).isEqualTo("저장 버튼이 안 보여요\n두 번째 줄");
        assertThat(f.path("status").asString()).isEqualTo("NEW");
        assertThat(Instant.parse(f.path("at").asString())).isEqualTo(sent);
        assertThat(f.path("doneBy").isNull()).isTrue();
    }

    @Test
    void theBodyIsRequiredAndAtMost4000Characters() {
        TestSession u = user(Role.BA);
        for (String blank : new String[] {"", "   \n "}) {
            TestResponse r = u.post("/api/feedback", feedback(blank));
            assertThat(r.status()).as("body '%s'", blank).isEqualTo(400);
            assertThat(r.json().path("code").asString()).isEqualTo("INVALID_REQUEST");
        }
        Map<String, Object> none = feedback("x");
        none.remove("body");
        assertThat(u.post("/api/feedback", none).status()).isEqualTo(400);
        assertThat(u.post("/api/feedback", feedback("가".repeat(4_001))).status()).isEqualTo(400);
        TestResponse longest = u.post("/api/feedback", feedback("가".repeat(4_000)));
        assertThat(longest.status()).isEqualTo(200);
        long id = longest.json().path("id").asLong();
        assertThat(find(admin().get("/api/admin/feedback"), id).path("body").asString()).hasSize(4_000);
    }

    @Test
    void thePageIsAPathInsideTheApp() {
        TestSession u = user(Role.DEV);
        for (String page : new String[] {"https://elsewhere.example/x", "//elsewhere.example/x", "javascript:alert(1)", "lists/SCREEN"}) {
            Map<String, Object> body = feedback("링크");
            body.put("page", page);
            assertThat(u.post("/api/feedback", body).status()).as(page).isEqualTo(400);
        }
    }

    @Test
    void signedOutCannotSend() {
        assertThat(anon().post("/api/feedback", feedback("누구세요")).status()).isEqualTo(401);
    }

    @Test
    void onlyAnAdminListsOrMarksDone() {
        long id = user(Role.BUSINESS).post("/api/feedback", feedback("권한 확인")).json().path("id").asLong();
        for (Role role : new Role[] {Role.BA, Role.DEV, Role.BUSINESS, Role.VIEWER}) {
            TestSession s = user(role);
            assertThat(s.get("/api/admin/feedback").status()).as("%s lists", role).isEqualTo(403);
            assertThat(s.post("/api/admin/feedback/" + id + "/done", Map.of()).status()).as("%s marks done", role).isEqualTo(403);
        }
        assertThat(find(admin().get("/api/admin/feedback?status=NEW"), id).path("status").asString()).isEqualTo("NEW");
    }

    @Test
    void markingDoneMovesItToDoneOnceAndKeepsWhoAndWhen() {
        long id = user(Role.BUSINESS).post("/api/feedback", feedback("처리해 주세요")).json().path("id").asLong();
        TestSession admin = admin();
        String adminName = jdbc.sql("select display_name from app_user where login = 'admin'").query(String.class).single();
        Instant doneAt = Instant.parse("2026-11-26T05:00:00Z");
        clock.set(doneAt);

        TestResponse done = admin.post("/api/admin/feedback/" + id + "/done", Map.of());
        assertThat(done.status()).isEqualTo(200);
        assertThat(done.json().path("status").asString()).isEqualTo("DONE");
        assertThat(done.json().path("doneBy").asString()).isEqualTo(adminName);
        assertThat(Instant.parse(done.json().path("doneAt").asString())).isEqualTo(doneAt);

        assertThat(ids(admin.get("/api/admin/feedback?status=NEW"))).doesNotContain(id);
        assertThat(ids(admin.get("/api/admin/feedback?status=DONE"))).contains(id);
        assertThat(ids(admin.get("/api/admin/feedback"))).contains(id);

        clock.advance(Duration.ofHours(1));
        TestResponse again = admin.post("/api/admin/feedback/" + id + "/done", Map.of());
        assertThat(again.status()).isEqualTo(200);
        assertThat(Instant.parse(again.json().path("doneAt").asString())).as("the first 처리 stands").isEqualTo(doneAt);

        assertThat(admin.post("/api/admin/feedback/999999999/done", Map.of()).status()).isEqualTo(404);
    }
}
