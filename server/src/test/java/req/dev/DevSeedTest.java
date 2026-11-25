package req.dev;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.DefaultApplicationArguments;
import req.project.ProjectRepository;
import req.support.IntegrationTest;

/** Runs the seed (the dev/e2e profiles do this at start) and checks it is idempotent. */
@org.springframework.test.context.ActiveProfiles("dev")
class DevSeedTest extends IntegrationTest {

    @Autowired DevSeed seed;
    @Autowired ProjectRepository projects;

    @Test
    void seedsBizSystemAndAssignmentsIdempotently() {
        seed.run(new DefaultApplicationArguments());
        seed.run(new DefaultApplicationArguments());
        // Other tests add their own 업무 and systems to other projects; only the seeded project's count.
        long project = projects.projects().getFirst().id();
        assertThat(jdbc.sql("select count(*) from biz where project_id = ? and code in ('AC','FM','MG')").param(project).query(Long.class).single())
                .isEqualTo(3);
        assertThat(jdbc.sql("select count(*) from current_system where project_id = ? and name = 'WINGS+'").param(project).query(Long.class).single())
                .isEqualTo(1);
        assertThat(jdbc.sql("""
                select string_agg(u.login || ':' || b.code, ',' order by u.login) from user_biz ub
                join app_user u on u.id = ub.user_id join biz b on b.id = ub.biz_id
                where u.login in ('ba1','ba2','dev1','biz1','viewer1')""").query(String.class).single())
                .isEqualTo("ba1:MG,ba2:AC,dev1:MG");
    }
}
