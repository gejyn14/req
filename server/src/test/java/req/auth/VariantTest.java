package req.auth;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;
import req.support.IntegrationTest;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** The A/B test's variant: B for every user unless an admin sets A, the user's to see, and written on each 의견. */
class VariantTest extends IntegrationTest {

    private long id(String login) {
        return jdbc.sql("select id from app_user where login = ?").param(login).query(Long.class).single();
    }

    @Test
    void onlyAnAdminSetsAVariant_theUserSeesIt_andTheirFeedbackCarriesIt() {
        String login = uniqueLogin();
        TestSession business = loginFresh(login, Role.BUSINESS);
        long user = id(login);
        assertThat(business.get("/api/auth/me").json().path("uiVariant").asString()).isEqualTo("B");

        TestSession pm = user(Role.PM);
        assertThat(pm.patch("/api/admin/users/" + user, Map.of("uiVariant", "A")).status()).isEqualTo(403);
        assertThat(admin().patch("/api/admin/users/" + user, Map.of("uiVariant", "C")).status()).isEqualTo(400);
        assertThat(admin().patch("/api/admin/users/" + user, Map.of("uiVariant", "A")).json().path("uiVariant").asString()).isEqualTo("A");
        assertThat(business.get("/api/auth/me").json().path("uiVariant").asString()).isEqualTo("A");
        assertThat(admin().patch("/api/admin/users/" + user, Map.of("uiVariant", "B")).json().path("uiVariant").asString()).isEqualTo("B");
        assertThat(business.get("/api/auth/me").json().path("uiVariant").asString()).isEqualTo("B");

        long sent = business.post("/api/feedback", Map.of("body", "명세가 어디 있는지 몰랐어요", "purpose", "화면 명세 확인")).json().path("id").asLong();
        JsonNode found = null;
        for (JsonNode f : admin().get("/api/admin/feedback?variant=B").json()) if (f.path("id").asLong() == sent) found = f;
        assertThat(found).isNotNull();
        assertThat(found.path("variant").asString()).isEqualTo("B");
        assertThat(found.path("purpose").asString()).isEqualTo("화면 명세 확인");
        for (JsonNode f : admin().get("/api/admin/feedback?variant=A").json()) assertThat(f.path("id").asLong()).isNotEqualTo(sent);

        assertThat(business.post("/api/usage/page-views", Map.of("page", "owner")).status()).isEqualTo(200);
        assertThat(business.post("/api/usage/page-views", Map.of("page", "nowhere")).status()).isEqualTo(400);
    }
}
