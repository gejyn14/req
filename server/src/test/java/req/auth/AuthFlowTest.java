package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;

class AuthFlowTest extends IntegrationTest {

    @Test
    void loginThenMe() {
        var s = loginFresh("u1", Role.BA);
        assertThat(s.get("/api/auth/me").json().path("login").asString()).isEqualTo("u1");
    }

    @Test
    void fiveWrongPasswordsLockForFifteenMinutes() {
        createUser("u2");
        for (int i = 0; i < 5; i++) {
            assertThat(anon().post("/api/auth/login", Map.of("login", "u2", "password", "wrong")).status()).isEqualTo(401);
        }
        var r = anon().post("/api/auth/login", Map.of("login", "u2", "password", PW));
        assertThat(r.status()).isEqualTo(423);
        assertThat(r.json().path("code").asString()).isEqualTo("LOCKED");
        assertThat(r.json().path("until").asString()).isNotEmpty();
        clock.advance(Duration.ofMinutes(15).plusSeconds(1));
        assertThat(anon().post("/api/auth/login", Map.of("login", "u2", "password", PW)).status()).isEqualTo(200);
    }

    @Test
    void mustChangePasswordBlocksOtherApis() {
        String login = uniqueLogin();
        var tmp = createUserWithTempPassword(login, Role.ADMIN);
        TestSession s = anon();
        TestResponse l = s.post("/api/auth/login", Map.of("login", login, "password", tmp.get("tempPassword")));
        assertThat(l.status()).isEqualTo(200);
        assertThat(l.json().path("user").path("mustChangePassword").asBoolean()).isTrue();
        TestResponse blocked = s.get("/api/admin/users");
        assertThat(blocked.status()).isEqualTo(403);
        assertThat(blocked.json().path("code").asString()).isEqualTo("PASSWORD_CHANGE_REQUIRED");
        assertThat(s.get("/api/auth/me").status()).isEqualTo(200);
        assertThat(s.post("/api/auth/password", Map.of("current", tmp.get("tempPassword"), "next", PW)).status()).isEqualTo(200);
        assertThat(s.get("/api/admin/users").status()).isEqualTo(200);
    }

    @Test
    void passwordChangeEnforcesPolicyAndCurrentPassword() {
        var s = loginFresh(uniqueLogin(), Role.BA);
        var weak = s.post("/api/auth/password", Map.of("current", PW, "next", "short1"));
        assertThat(weak.status()).isEqualTo(400);
        assertThat(weak.json().path("code").asString()).isEqualTo("PASSWORD_POLICY");
        assertThat(s.post("/api/auth/password", Map.of("current", "nope", "next", "Another1Pass!")).status()).isEqualTo(400);
    }

    @Test
    void nonAdminCannotUseAdminApi() {
        var s = user(Role.BA);
        var r = s.get("/api/admin/users");
        assertThat(r.status()).isEqualTo(403);
        assertThat(r.json().path("code").asString()).isEqualTo("FORBIDDEN");
    }

    @Test
    void deactivatedUserLosesSession() {
        String login = uniqueLogin();
        var s = loginFresh(login, Role.BA);
        long id = s.get("/api/auth/me").json().path("id").asLong();
        assertThat(admin().patch("/api/admin/users/" + id, Map.of("active", false)).status()).isEqualTo(200);
        assertThat(s.get("/api/auth/me").status()).isEqualTo(401);
        assertThat(anon().post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(401);
    }

    @Test
    void adminCanUpdateAndResetPassword() {
        String login = uniqueLogin();
        createUser(login, Role.BA);
        var admin = admin();
        long id = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
        var upd = admin.patch("/api/admin/users/" + id, Map.of("role", "DEV", "displayName", "새이름", "department", "팀"));
        assertThat(upd.status()).isEqualTo(200);
        assertThat(upd.json().path("role").asString()).isEqualTo("DEV");
        var reset = admin.post("/api/admin/users/" + id + "/reset-password", Map.of());
        assertThat(reset.status()).isEqualTo(200);
        String tmp = reset.json().path("tempPassword").asString();
        var l = anon().post("/api/auth/login", Map.of("login", login, "password", tmp));
        assertThat(l.status()).isEqualTo(200);
        assertThat(l.json().path("user").path("mustChangePassword").asBoolean()).isTrue();
        assertThat(admin.get("/api/admin/users").json().findValuesAsString("login")).contains(login);
    }

    @Test
    void postWithoutCsrfIs403() {
        var s = loginFresh(uniqueLogin(), Role.BA);
        assertThat(s.postWithoutCsrf("/api/auth/logout", Map.of()).status()).isEqualTo(403);
        assertThat(s.get("/api/auth/me").status()).isEqualTo(200);
    }

    @Test
    void unauthenticatedApiIsJson401() {
        var r = anon().get("/api/auth/me");
        assertThat(r.status()).isEqualTo(401);
        assertThat(r.header("content-type")).startsWith("application/json");
        assertThat(r.json().path("code").asString()).isEqualTo("UNAUTHENTICATED");
    }

    @Test
    void logoutEndsTheSession() {
        var s = loginFresh(uniqueLogin(), Role.BA);
        assertThat(s.post("/api/auth/logout", Map.of()).status()).isEqualTo(200);
        assertThat(s.get("/api/auth/me").status()).isEqualTo(401);
    }

    @Test
    void auditRecordsOkAndFail() {
        createUser("u3");
        anon().post("/api/auth/login", Map.of("login", "u3", "password", "wrong"));
        anon().post("/api/auth/login", Map.of("login", "u3", "password", PW));
        List<String> actions = jdbc.sql("select action from audit_log where login = 'u3' and action like 'LOGIN%' order by id")
                .query(String.class).list();
        // createUser logs in once with the temporary password before this.
        assertThat(actions.subList(actions.size() - 2, actions.size())).containsExactly("LOGIN_FAIL", "LOGIN_OK");
    }

    @Test
    void sessionTimeoutIs30Minutes() {
        assertThat(env.getProperty("server.servlet.session.timeout")).isEqualTo("30m");
    }

    @Test
    void bootstrapCreatedAdmin() {
        var role = jdbc.sql("select role from app_user where login = 'admin'").query(String.class).single();
        assertThat(role).isEqualTo("ADMIN");
    }
}
