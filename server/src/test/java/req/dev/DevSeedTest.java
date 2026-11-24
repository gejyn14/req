package req.dev;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.DefaultApplicationArguments;
import req.support.IntegrationTest;

/** Runs the seed (the dev/e2e profiles do this at start) and checks it is idempotent. */
@org.springframework.test.context.ActiveProfiles("dev")
class DevSeedTest extends IntegrationTest {

    @Autowired DevSeed seed;

    @Test
    void seedsBizSystemAndAssignmentsIdempotently() {
        seed.run(new DefaultApplicationArguments());
        seed.run(new DefaultApplicationArguments());
        assertThat(jdbc.sql("select count(*) from biz where code in ('AC','FM','MG')").query(Long.class).single()).isEqualTo(3);
        assertThat(jdbc.sql("select count(*) from current_system where name = 'WINGS+'").query(Long.class).single()).isEqualTo(1);
        assertThat(jdbc.sql("""
                select string_agg(u.login || ':' || b.code, ',' order by u.login) from user_biz ub
                join app_user u on u.id = ub.user_id join biz b on b.id = ub.biz_id
                where u.login in ('ba1','ba2','dev1','biz1','viewer1')""").query(String.class).single())
                .isEqualTo("ba1:MG,ba2:AC,dev1:MG");
    }
}
