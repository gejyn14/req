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
        String login = uniqueLogin();
        var s = loginFresh(login, Role.BA);
        assertThat(s.get("/api/auth/me").json().path("login").asString()).isEqualTo(login);
    }

    @Test
    void theAppsSignInOutlivesTheApp_aBrowsersEndsWithIt() {
        String login = uniqueLogin();
        createUser(login);
        TestSession app = anon();
        TestResponse kept = app.post("/api/auth/login", Map.of("login", login, "password", PW, "keep", true));
        assertThat(kept.headers().allValues("Set-Cookie")).filteredOn(c -> c.startsWith("JSESSIONID="))
                .last().satisfies(c -> assertThat(c).contains("Max-Age=" + Duration.ofDays(30).toSeconds()).contains("HttpOnly"));
        assertThat(app.get("/api/auth/me").status()).isEqualTo(200);

        TestResponse browser = anon().post("/api/auth/login", Map.of("login", login, "password", PW));
        assertThat(browser.headers().allValues("Set-Cookie")).filteredOn(c -> c.startsWith("JSESSIONID=")).isNotEmpty()
                .noneMatch(c -> c.contains("Max-Age"));
    }

    @Test
    void fiveWrongPasswordsLockForFifteenMinutes() {
        String u2 = uniqueLogin();
        createUser(u2);
        for (int i = 0; i < 5; i++) {
            assertThat(anon().post("/api/auth/login", Map.of("login", u2, "password", "wrong")).status()).isEqualTo(401);
        }
        var r = anon().post("/api/auth/login", Map.of("login", u2, "password", PW));
        assertThat(r.status()).isEqualTo(423);
        assertThat(r.json().path("code").asString()).isEqualTo("LOCKED");
        assertThat(r.json().path("until").asString()).isNotEmpty();
        clock.advance(Duration.ofMinutes(15).plusSeconds(1));
        assertThat(anon().post("/api/auth/login", Map.of("login", u2, "password", PW)).status()).isEqualTo(200);
    }

    @Test
    void parallelWrongGuessesCannotOutrunTheLock() throws Exception {
        String login = uniqueLogin();
        createUser(login);
        int n = 10;
        var start = new java.util.concurrent.CountDownLatch(1);
        var pool = java.util.concurrent.Executors.newFixedThreadPool(n);
        try {
            List<java.util.concurrent.Future<Integer>> results = new java.util.ArrayList<>();
            for (int i = 0; i < n; i++) {
                results.add(pool.submit(() -> {
                    var s = anon();
                    s.get("/actuator/health"); // XSRF cookie before the race
                    start.await();
                    return s.post("/api/auth/login", Map.of("login", login, "password", "wrong")).status();
                }));
            }
            start.countDown();
            int unauthorized = 0, locked = 0;
            for (var f : results) {
                int status = f.get();
                if (status == 401) unauthorized++;
                else if (status == 423) locked++;
            }
            assertThat(unauthorized).isLessThanOrEqualTo(5);
            assertThat(unauthorized + locked).isEqualTo(n);
        } finally {
            pool.shutdownNow();
        }
        assertThat(anon().post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(423);
    }

    @Test
    void adminListShowsLockUntilItExpires() {
        String login = uniqueLogin();
        createUser(login);
        for (int i = 0; i < 5; i++) anon().post("/api/auth/login", Map.of("login", login, "password", "wrong"));
        assertThat(lockedFlag(login)).isTrue();
        clock.advance(Duration.ofMinutes(15).plusSeconds(1));
        assertThat(lockedFlag(login)).isFalse();
    }

    private boolean lockedFlag(String login) {
        for (var u : admin().get("/api/admin/users").json()) {
            if (login.equals(u.path("login").asString())) return u.path("locked").asBoolean();
        }
        throw new AssertionError("user not listed: " + login);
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
        String u3 = uniqueLogin();
        createUser(u3);
        anon().post("/api/auth/login", Map.of("login", u3, "password", "wrong"));
        anon().post("/api/auth/login", Map.of("login", u3, "password", PW));
        List<String> actions = jdbc.sql("select action from audit_log where login = ? and action like 'LOGIN%' order by id")
                .param(u3).query(String.class).list();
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
