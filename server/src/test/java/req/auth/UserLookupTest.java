package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import req.support.IntegrationTest;
import req.support.TestResponse;
import tools.jackson.databind.JsonNode;

class UserLookupTest extends IntegrationTest {

    /** A user straight in the table: names and the active flag under the test's control. */
    private long insertUser(String login, String displayName, boolean active) {
        return jdbc.sql("""
                insert into app_user (login, display_name, department, password_hash, role, active, must_change_password)
                values (?, ?, '조회팀', 'x', 'BA', ?, false) returning id""")
                .param(login).param(displayName).param(active).query(Long.class).single();
    }

    private static JsonNode byId(JsonNode list, long id) {
        for (JsonNode u : list) if (u.path("id").asLong() == id) return u;
        return null;
    }

    private static int indexOf(JsonNode list, long id) {
        for (int i = 0; i < list.size(); i++) if (list.get(i).path("id").asLong() == id) return i;
        return -1;
    }

    @Test
    void viewerListsEveryUserByNameIncludingInactiveOnes() {
        String tok = uniqueLogin().substring(1, 9);
        long b = insertUser("lb" + tok, "zz-b " + tok, true);
        long a = insertUser("la" + tok, "zz-a " + tok, false);

        TestResponse r = user(Role.VIEWER).get("/api/users");
        assertThat(r.status()).isEqualTo(200);
        JsonNode inactive = byId(r.json(), a);
        assertThat(inactive).isNotNull();
        assertThat(inactive.path("login").asString()).isEqualTo("la" + tok);
        assertThat(inactive.path("displayName").asString()).isEqualTo("zz-a " + tok);
        assertThat(inactive.path("department").asString()).isEqualTo("조회팀");
        assertThat(inactive.path("active").asBoolean()).isFalse();
        List<String> names = new ArrayList<>();
        inactive.propertyNames().forEach(names::add);
        assertThat(names).containsExactlyInAnyOrder("id", "login", "displayName", "department", "active");
        assertThat(byId(r.json(), b).path("active").asBoolean()).isTrue();
        assertThat(indexOf(r.json(), a)).isLessThan(indexOf(r.json(), b)); // ordered by displayName
    }

    @Test
    void qMatchesLoginOrNameIgnoringCaseAmongActiveUsersOnly() {
        String tok = uniqueLogin().substring(1, 9);
        long byLogin = insertUser("Q" + tok + "x", "검색 하나", true);
        long byName = insertUser("q2" + uniqueLogin(), "이름 " + tok.toUpperCase(), true);
        long gone = insertUser("q3" + tok, "퇴사자", false);

        TestResponse r = user(Role.VIEWER).get("/api/users?q=" + tok.toUpperCase());
        assertThat(r.status()).isEqualTo(200);
        assertThat(byId(r.json(), byLogin)).isNotNull();
        assertThat(byId(r.json(), byName)).isNotNull();
        assertThat(byId(r.json(), gone)).isNull();
        for (JsonNode u : r.json()) assertThat(u.path("active").asBoolean()).isTrue();
    }

    @Test
    void qReturnsAtMostTwenty() {
        String tok = uniqueLogin().substring(1, 9);
        for (int i = 0; i < 25; i++) insertUser("m" + i + "x" + tok, "다수 " + tok + " " + i, true);
        TestResponse r = user(Role.VIEWER).get("/api/users?q=" + tok);
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json()).hasSize(20);
    }

    @Test
    void signInIsRequired() {
        assertThat(anon().get("/api/users").status()).isEqualTo(401);
        assertThat(anon().get("/api/users?q=a").status()).isEqualTo(401);
    }
}
