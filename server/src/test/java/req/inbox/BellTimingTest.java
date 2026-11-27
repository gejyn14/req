package req.inbox;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Arrays;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.ProjectSeed;
import req.template.TemplateService;

/**
 * The bell's first page on U1's 50,050-item project for a user with an unread CHANGE note on every item that has
 * children, each naming the child that changed (the join that reads its code). 20 timed reads after 12 warm-ups, p95
 * under 100 ms. Prints BELL_TIMING lines. Only with IMPORT_TIMING_50K=1.
 */
@EnabledIfEnvironmentVariable(named = "IMPORT_TIMING_50K", matches = "1")
class BellTimingTest extends IntegrationTest {

    private static final int RUNS = 20;

    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired Inbox inbox;

    @Test
    void theFirstPageOfABellFullOfChildChangesReadsInTime() {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        long p = projects.createProject("BT" + UUID.randomUUID().toString().substring(0, 6), "종 시간", null);
        ProjectSeed seed = new ProjectSeed(jdbc, jsonMapper, projects, templates, admin, p);
        try {
            seed.seed();
            int notes = jdbc.sql("""
                    insert into notification (user_id, project_id, kind, item_id, actor_id, count, detail, created_at, updated_at)
                    select ?, ?, 'CHANGE', x.parent_id, ?, 1, jsonb_build_object('childId', x.id), now() - make_interval(secs => x.id % 86400),
                      now() - make_interval(secs => x.id % 86400)
                    from (select distinct on (c.parent_id) c.parent_id, c.id from item c where c.project_id = ? and c.parent_id is not null
                      order by c.parent_id, c.id) x""")
                    .param(admin.id()).param(p).param(admin.id()).param(p).update();
            jdbc.sql("vacuum (analyze) notification").update();
            for (int i = 0; i < 12; i++) inbox.page(admin, p, null);
            long[] us = new long[RUNS];
            for (int i = 0; i < RUNS; i++) {
                long t0 = System.nanoTime();
                assertThat(inbox.page(admin, p, null).items()).hasSize(50);
                us[i] = (System.nanoTime() - t0) / 1_000;
            }
            Arrays.sort(us);
            long p95 = us[(int) Math.ceil(RUNS * 0.95) - 1];
            System.out.printf("BELL_TIMING first page of %d unread child changes: p50=%.1f p95=%.1f max=%.1f ms; first: %s%n", notes, us[RUNS / 2] / 1000.0,
                    p95 / 1000.0, us[RUNS - 1] / 1000.0, inbox.page(admin, p, null).items().getFirst().summary());
            assertThat(inbox.page(admin, p, null).items().getFirst().summary()).contains(" · ");
            assertThat(p95).isLessThan(100_000);
        } finally {
            jdbc.sql("delete from notification where project_id = ?").param(p).update();
            seed.delete();
        }
    }
}
