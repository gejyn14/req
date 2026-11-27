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
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import req.auth.Role;
import tools.jackson.databind.json.JsonMapper;

/**
 * Base of every integration test: the application on a random port, a singleton PostgreSQL, a settable clock, and
 * helpers that log in through the real HTTP API.
 *
 * <p>The change queue's lanes do not drain in the background ({@link #NO_LANES}): every cached context shares the one
 * database, and a lane running in one would take the rows a test in another is looking at. A test drains with
 * {@code ChangeReactor.drainNow()}. Nor does 버전 기록 thin out on its nightly schedule ({@link #NO_THINNING}): a test
 * thins its own documents. The contexts that do not extend this class (SpaFallbackTest, StartupChecksTest) set both too.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import({TestcontainersConfig.class, IntegrationTest.TestClockConfig.class})
@TestPropertySource(properties = {IntegrationTest.NO_LANES, IntegrationTest.NO_THINNING, IntegrationTest.NO_RECORDING, IntegrationTest.NO_COPY_GAP})
public abstract class IntegrationTest {

    public static final String NO_LANES = "req.changes.background=false";
    public static final String NO_THINNING = "req.doc.thin-cron=-";
    /** Nor is the 현황 recorded at night or at start (req.status.StatusRecorder): a test records its own project. */
    public static final String NO_RECORDING = "req.status.record-cron=-";
    /** Nor do readable copies wait for req.doc.readable-gap: a socket's copies are stored in its order. DocReadableGapTest sets one. */
    public static final String NO_COPY_GAP = "req.doc.readable-gap=0s";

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

    /** Attachment files of every test context: a temporary folder, deleted when the JVM exits. */
    @DynamicPropertySource
    static void storage(DynamicPropertyRegistry registry) {
        registry.add("req.storage.dir", () -> TempStorage.dir().toString());
    }

    /**
     * Connections each test context keeps open on the one test database. Every cached context keeps its pool, and the
     * suite runs about ten of them against PostgreSQL's 100: the application's own 20 would take it past that. The
     * contexts that do not extend this class (SpaFallbackTest, StartupChecksTest) take it too.
     */
    public static final int TEST_POOL = 4;

    @DynamicPropertySource
    static void pool(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.hikari.maximum-pool-size", () -> TEST_POOL);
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

    /**
     * A new user with the role, password change done, logged in. Each of {@code bizCodes} is assigned in the
     * bootstrap project, and the 업무 is created first when the code does not exist yet.
     */
    protected TestSession user(Role role, String... bizCodes) {
        String login = uniqueLogin();
        createUser(login, role);
        if (bizCodes.length > 0) {
            long projectId = jdbc.sql("select min(id) from project").query(Long.class).single();
            long userId = jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
            var ids = new java.util.ArrayList<Long>();
            for (String code : bizCodes) {
                jdbc.sql("""
                        insert into biz (project_id, code, name, sort_key)
                        values (?, ?, ?, lpad((select count(*) + 1 from biz where project_id = ?)::text, 8, '0'))
                        on conflict (project_id, code) do nothing""")
                        .param(projectId).param(code).param(code).param(projectId).update();
                ids.add(jdbc.sql("select id from biz where project_id = ? and code = ?").param(projectId).param(code)
                        .query(Long.class).single());
            }
            TestResponse r = admin().put("/api/admin/users/" + userId + "/biz", Map.of("bizIds", ids));
            if (r.status() != 200) throw new IllegalStateException("assign biz failed: " + r.status() + " " + r.json());
        }
        TestSession s = anon();
        TestResponse l = s.post("/api/auth/login", Map.of("login", login, "password", PW));
        if (l.status() != 200) throw new IllegalStateException("login failed: " + l.json());
        return s;
    }
}
