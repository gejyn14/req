package req.support;

import java.time.Clock;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.core.env.Environment;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.crypto.password.PasswordEncoder;
import req.auth.Role;
import tools.jackson.databind.json.JsonMapper;

/**
 * Base of every integration test: the application on a random port, a singleton PostgreSQL, a settable clock, and
 * helpers that log in through the real HTTP API.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import({TestcontainersConfig.class, IntegrationTest.TestClockConfig.class})
public abstract class IntegrationTest {

    /** Password given to users the helpers create. */
    public static final String PW = "Passw0rd!test1";
    private static final String ADMIN_PW = "Adm1n!testpass";
    private static boolean adminReady;

    @TestConfiguration(proxyBeanMethods = false)
    static class TestClockConfig {
        @Bean
        @Primary
        MutableClock testClock() {
            return new MutableClock(Instant.now());
        }
    }

    @LocalServerPort protected int port;
    @Autowired protected MutableClock clock;
    @Autowired protected Environment env;
    @Autowired protected JsonMapper jsonMapper;
    @Autowired protected JdbcClient jdbc;
    @Autowired protected Clock springClock;
    @Autowired protected PasswordEncoder passwordEncoder;

    protected static String uniqueLogin() {
        return "t" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    }

    /** A session with no login. */
    protected TestSession anon() {
        return new TestSession(port, jsonMapper);
    }

    /**
     * Logs in as admin. Once per JVM the admin's password is set to a known value straight in the database (whatever
     * bootstrap created it), so this works however the tests are started.
     */
    protected TestSession admin() {
        synchronized (IntegrationTest.class) {
            if (!adminReady) {
                jdbc.sql("""
                        update app_user set password_hash = ?, must_change_password = false, active = true,
                          failed_logins = 0, locked_until = null where login = 'admin'""")
                        .param(passwordEncoder.encode(ADMIN_PW)).update();
                adminReady = true;
            }
        }
        TestSession s = anon();
        TestResponse r = s.post("/api/auth/login", Map.of("login", "admin", "password", ADMIN_PW));
        if (r.status() != 200) throw new IllegalStateException("admin login failed: " + r.status() + " " + r.json());
        return s;
    }

    /** Creates a user through the admin API and returns login/tempPassword. */
    protected Map<String, String> createUserWithTempPassword(String login, Role role) {
        TestResponse r = admin().post("/api/admin/users", Map.of("login", login, "displayName", "이름 " + login,
                "department", "테스트팀", "role", role.name()));
        if (r.status() != 200) throw new IllegalStateException("create user failed: " + r.status() + " " + r.json());
        return Map.of("login", login, "tempPassword", r.json().path("tempPassword").asString());
    }

    /** Creates a user whose first password change is already done; its password is {@link #PW}. */
    protected void createUser(String login, Role role) {
        var tmp = createUserWithTempPassword(login, role);
        TestSession s = anon();
        TestResponse l = s.post("/api/auth/login", Map.of("login", login, "password", tmp.get("tempPassword")));
        if (l.status() != 200) throw new IllegalStateException("first login failed: " + l.json());
        TestResponse c = s.post("/api/auth/password", Map.of("current", tmp.get("tempPassword"), "next", PW));
        if (c.status() != 200) throw new IllegalStateException("password change failed: " + c.json());
        s.post("/api/auth/logout", Map.of());
    }

    protected void createUser(String login) {
        createUser(login, Role.BA);
    }

    /** A new user with the role, logged in. */
    protected TestSession loginFresh(String login, Role role) {
        createUser(login, role);
        TestSession s = anon();
        TestResponse l = s.post("/api/auth/login", Map.of("login", login, "password", PW));
        if (l.status() != 200) throw new IllegalStateException("login failed: " + l.json());
        return s;
    }

    /** A new user with the role, password change done, logged in. */
    protected TestSession user(Role role, String... bizCodes) {
        // Task 3 assigns 업무 (bizCodes) to the user; the 업무 tables do not exist yet.
        return loginFresh(uniqueLogin(), role);
    }
}
