package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** 회원 가입: a request from the login page is no account until someone who may create one of the role approves it. */
class SignupTest extends IntegrationTest {

    private static final String CHOSEN = "Ch0sen!signup";

    @Autowired ProjectService projects;

    private TestResponse signup(String login, String role) {
        return anon().post("/api/auth/signup", Map.of("login", login, "displayName", "가입 " + login, "department", "영업팀",
                "password", CHOSEN, "role", role));
    }

    private JsonNode pending(String login) {
        for (JsonNode r : admin().get("/api/admin/signups").json()) {
            if (login.equals(r.path("login").asString())) return r;
        }
        return null;
    }

    private long requestId(String login) {
        return jdbc.sql("select id from signup_request where login = ?").param(login).query(Long.class).single();
    }

    private TestResponse login(String login, String password) {
        return anon().post("/api/auth/login", Map.of("login", login, "password", password));
    }

    @Test
    void aRequestWaitsThenTheApprovedAccountSignsInWithItsOwnPassword() {
        String login = uniqueLogin();
        TestResponse sent = signup(login, "BUSINESS");
        assertThat(sent.status()).as("%s", sent.json()).isEqualTo(200);
        assertThat(sent.json().size()).as("says nothing of the request").isZero();
        assertThat(jdbc.sql("select count(*) from app_user where login = ?").param(login).query(Long.class).single()).isZero();

        TestResponse waiting = login(login, CHOSEN);
        assertThat(waiting.status()).isEqualTo(403);
        assertThat(waiting.json().path("code").asString()).isEqualTo("SIGNUP_PENDING");
        assertThat(waiting.json().path("message").asString()).isEqualTo("가입 승인을 기다리고 있습니다.");
        TestResponse guess = login(login, "NotTheirs123");
        assertThat(guess.status()).as("a wrong password learns nothing of the request").isEqualTo(401);

        JsonNode row = pending(login);
        assertThat(row).isNotNull();
        assertThat(row.path("displayName").asString()).isEqualTo("가입 " + login);
        assertThat(row.path("department").asString()).isEqualTo("영업팀");
        assertThat(row.path("role").asString()).isEqualTo("BUSINESS");
        assertThat(row.has("passwordHash")).isFalse();

        long project = jdbc.sql("select min(id) from project").query(Long.class).single();
        long biz = projects.createBiz(project, "SU" + UUID.randomUUID().toString().substring(0, 6), "가입 업무").id();
        TestResponse ok = admin().post("/api/admin/signups/" + requestId(login) + "/approve", Map.of("role", "BA", "bizIds", List.of(biz)));
        assertThat(ok.status()).as("%s", ok.json()).isEqualTo(200);
        assertThat(ok.json().path("active").asBoolean()).isTrue();
        assertThat(ok.json().path("mustChangePassword").asBoolean()).isFalse();
        assertThat(pending(login)).isNull();

        TestSession s = anon();
        TestResponse in = s.post("/api/auth/login", Map.of("login", login, "password", CHOSEN));
        assertThat(in.status()).as("%s", in.json()).isEqualTo(200);
        JsonNode me = s.get("/api/auth/me").json();
        assertThat(me.path("role").asString()).isEqualTo("BA");
        assertThat(me.path("department").asString()).isEqualTo("영업팀");
        assertThat(me.path("mustChangePassword").asBoolean()).isFalse();
        assertThat(me.path("bizIds").get(0).asLong()).isEqualTo(biz);
        assertThat(s.get("/api/projects").status()).as("nothing asks for a new password").isEqualTo(200);

        assertThat(jdbc.sql("""
                select count(*) from audit_log where action = 'USER_CREATE' and login = 'admin' and detail ->> 'target' = ?
                  and detail ->> 'role' = 'BA' and (detail ->> 'signup')::boolean""").param(login).query(Long.class).single()).isEqualTo(1);
        assertThat(jdbc.sql("select count(*) from audit_log where action = 'SIGNUP_REQUEST' and login = ?").param(login)
                .query(Long.class).single()).isEqualTo(1);
    }

    @Test
    void aRejectedRequestSignsInLikeNoAccountAndFreesItsLogin() {
        String login = uniqueLogin();
        assertThat(signup(login, "DEV").status()).isEqualTo(200);
        assertThat(admin().post("/api/admin/signups/" + requestId(login) + "/reject", Map.of()).status()).isEqualTo(200);
        assertThat(pending(login)).isNull();

        TestResponse r = login(login, CHOSEN);
        assertThat(r.status()).isEqualTo(401);
        assertThat(r.json().path("code").asString()).isEqualTo("BAD_CREDENTIALS");
        assertThat(jdbc.sql("select count(*) from audit_log where action = 'SIGNUP_REJECT' and detail ->> 'target' = ?").param(login)
                .query(Long.class).single()).isEqualTo(1);
        assertThat(signup(login, "DEV").status()).as("the login is free again").isEqualTo(200);
        admin().post("/api/admin/signups/" + requestId(login) + "/reject", Map.of());
    }

    @Test
    void aTakenLoginIsRefusedTheSameWayWhetherAnAccountOrARequestHoldsIt() {
        String account = uniqueLogin();
        createUser(account);
        TestResponse byAccount = signup(account, "BA");
        assertThat(byAccount.status()).isEqualTo(409);

        String asked = uniqueLogin();
        assertThat(signup(asked, "BA").status()).isEqualTo(200);
        TestResponse byRequest = signup(asked, "VIEWER");
        assertThat(byRequest.status()).isEqualTo(409);
        assertThat(byRequest.json()).as("nothing tells the two apart").isEqualTo(byAccount.json());
        assertThat(byRequest.json().path("code").asString()).isEqualTo("DUPLICATE_LOGIN");

        TestResponse made = admin().post("/api/admin/users", Map.of("login", asked, "role", "BA"));
        assertThat(made.status()).as("an admin cannot take a login a request holds").isEqualTo(409);
        admin().post("/api/admin/signups/" + requestId(asked) + "/reject", Map.of());
    }

    @Test
    void aSignupFollowsThePasswordPolicyAndAsksForNoStaffRole() {
        String login = uniqueLogin();
        TestResponse weak = anon().post("/api/auth/signup", Map.of("login", login, "displayName", "약함", "password", "short1", "role", "BA"));
        assertThat(weak.status()).isEqualTo(400);
        assertThat(weak.json().path("code").asString()).isEqualTo("PASSWORD_POLICY");
        assertThat(weak.json().path("message").asString()).isEqualTo("비밀번호는 10자 이상이어야 합니다.");
        TestResponse same = anon().post("/api/auth/signup", Map.of("login", "abcdefgh12", "displayName", "같음", "password", "abcdefgh12", "role", "BA"));
        assertThat(same.json().path("message").asString()).isEqualTo("비밀번호는 아이디와 같을 수 없습니다.");
        for (String staff : List.of("ADMIN", "PM")) {
            TestResponse r = signup(uniqueLogin(), staff);
            assertThat(r.status()).isEqualTo(400);
            assertThat(r.json().path("code").asString()).isEqualTo("INVALID_ROLE");
        }
        TestResponse blank = anon().post("/api/auth/signup", Map.of("login", "has space", "displayName", "공백", "password", CHOSEN, "role", "BA"));
        assertThat(blank.json().path("code").asString()).isEqualTo("INVALID_LOGIN");
        assertThat(anon().postWithoutCsrf("/api/auth/signup", Map.of("login", uniqueLogin(), "displayName", "x", "password", CHOSEN,
                "role", "BA")).status()).as("CSRF as the login has it").isEqualTo(403);
        assertThat(jdbc.sql("select count(*) from signup_request where login = ?").param(login).query(Long.class).single()).isZero();
    }

    @Test
    void pastTheCapARequestIsRefusedUntilOneIsDecided() {
        int waiting = jdbc.sql("select count(*)::int from signup_request").query(Integer.class).single();
        List<String> filler = new ArrayList<>();
        for (int i = waiting; i < 100; i++) {
            String login = uniqueLogin();
            filler.add(login);
            jdbc.sql("insert into signup_request (login, display_name, password_hash, role, created_at) values (?, ?, 'x', 'BA', ?)")
                    .param(login).param("채움 " + i).param(OffsetDateTime.now()).update();
        }
        try {
            String late = uniqueLogin();
            TestResponse r = signup(late, "BA");
            assertThat(r.status()).isEqualTo(429);
            assertThat(r.json().path("code").asString()).isEqualTo("SIGNUP_FULL");
            assertThat(r.json().path("message").asString()).contains("관리자에게 계정을 부탁하세요");
            assertThat(jdbc.sql("select count(*) from signup_request where login = ?").param(late).query(Long.class).single()).isZero();

            assertThat(admin().post("/api/admin/signups/" + requestId(filler.get(0)) + "/reject", Map.of()).status()).isEqualTo(200);
            assertThat(signup(late, "BA").status()).as("one decided makes room").isEqualTo(200);
            filler.add(late);
        } finally {
            jdbc.sql("delete from signup_request where login = any (?)").param(filler.toArray(String[]::new)).update();
        }
    }

    @Test
    void onlyWhoMayCreateTheRoleDecides() {
        String login = uniqueLogin();
        assertThat(signup(login, "BA").status()).isEqualTo(200);
        long id = requestId(login);

        TestSession ba = user(Role.BA);
        assertThat(ba.get("/api/admin/signups").status()).isEqualTo(403);
        assertThat(ba.post("/api/admin/signups/" + id + "/approve", Map.of("role", "BA")).status()).isEqualTo(403);
        assertThat(ba.post("/api/admin/signups/" + id + "/reject", Map.of()).status()).isEqualTo(403);
        assertThat(user(Role.VIEWER).post("/api/admin/signups/" + id + "/approve", Map.of("role", "BA")).status()).isEqualTo(403);

        // a PM creates the accounts that are not staff, as POST /api/admin/users lets it: not an 관리자 one
        TestSession pm = user(Role.PM);
        TestResponse staff = pm.post("/api/admin/signups/" + id + "/approve", Map.of("role", "ADMIN"));
        assertThat(staff.status()).isEqualTo(403);
        assertThat(staff.json().path("code").asString()).isEqualTo("STAFF_ACCOUNT");
        assertThat(pending(login)).as("a refused approval leaves the request").isNotNull();
        assertThat(pm.post("/api/admin/signups/" + id + "/approve", Map.of("role", "BOSS")).json().path("code").asString()).isEqualTo("INVALID_ROLE");

        TestResponse ok = pm.post("/api/admin/signups/" + id + "/approve", Map.of("role", "DEV"));
        assertThat(ok.status()).as("%s", ok.json()).isEqualTo(200);
        assertThat(ok.json().path("role").asString()).isEqualTo("DEV");
        assertThat(pm.post("/api/admin/signups/" + id + "/approve", Map.of("role", "DEV")).status()).as("decided once").isEqualTo(404);
        assertThat(login(login, CHOSEN).status()).isEqualTo(200);
    }

    @Test
    void anUnknownBizLeavesTheRequestWaiting() {
        String login = uniqueLogin();
        assertThat(signup(login, "BA").status()).isEqualTo(200);
        TestResponse r = admin().post("/api/admin/signups/" + requestId(login) + "/approve", Map.of("role", "BA", "bizIds", List.of(-1)));
        assertThat(r.status()).isEqualTo(400);
        assertThat(pending(login)).isNotNull();
        assertThat(jdbc.sql("select count(*) from app_user where login = ?").param(login).query(Long.class).single()).isZero();
        admin().post("/api/admin/signups/" + requestId(login) + "/reject", Map.of());
    }
}
