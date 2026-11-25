package req.usage;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import req.auth.Role;
import req.support.IntegrationTest;
import req.support.TestSession;

class ActiveDaysTest extends IntegrationTest {

    @AfterEach
    void realTime() {
        clock.set(Instant.now());
    }

    private List<LocalDate> days(String login) {
        return jdbc.sql("select d.day from user_day d join app_user u on u.id = d.user_id where u.login = ? order by d.day")
                .param(login).query(LocalDate.class).list();
    }

    @Test
    void theFirstSignedInRequestOfEachSeoulDayWritesOneRowAndTheRestOfThatDayWriteNothing() {
        clock.set(Instant.parse("2031-03-10T14:59:58Z"));
        String login = uniqueLogin();
        TestSession s = loginFresh(login, Role.BUSINESS);
        s.get("/api/auth/me");
        s.get("/api/projects");
        assertThat(days(login)).containsExactly(LocalDate.of(2031, 3, 10));

        jdbc.sql("delete from user_day where user_id = (select id from app_user where login = ?)").param(login).update();
        s.get("/api/projects");
        assertThat(days(login)).as("a later request of the same day writes nothing, so a row removed stays removed").isEmpty();

        clock.set(Instant.parse("2031-03-10T15:00:00Z"));
        s.get("/api/projects");
        s.get("/api/auth/me");
        assertThat(days(login)).as("midnight in Seoul is 15:00 UTC").containsExactly(LocalDate.of(2031, 3, 11));
    }

    @Test
    void aSignedOutRequestWritesNothing() {
        clock.set(Instant.parse("2031-04-02T03:00:00Z"));
        String login = uniqueLogin();
        createUserWithTempPassword(login, Role.VIEWER);
        TestSession anon = anon();
        anon.get("/api/projects");
        anon.post("/api/auth/login", java.util.Map.of("login", login, "password", "wrong-password-1!"));
        assertThat(days(login)).isEmpty();
    }
}
