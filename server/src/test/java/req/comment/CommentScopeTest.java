package req.comment;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * A thread knows its item's project and type, a comment its thread's project (V13), so a list's open-thread counts read
 * that list's threads only: before, they scanned every project's items (67 ms with ten projects of 50,000 items).
 */
class CommentScopeTest extends IntegrationTest {

    @Autowired ProjectService projects;
    @Autowired TransactionTemplate tx;

    private long project(String name) {
        return projects.createProject("K" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), name, null);
    }

    private long adminId() {
        return jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
    }

    /** {@code n} SCREEN items in the project, each with an open thread holding one comment. */
    private void itemsWithOpenThreads(long p, int n) {
        long uid = adminId();
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, created_by, updated_by)
                select ?, 'SCREEN', 'K' || g, 'n', lpad(g::text, 8, '0'), ?, ? from generate_series(1, ?) g""")
                .param(p).param(uid).param(uid).param(n).update();
        jdbc.sql("""
                insert into comment_thread (project_id, item_id, created_by)
                select ?, i.id, ? from item i where i.project_id = ?""").param(p).param(uid).param(p).update();
        jdbc.sql("insert into comment (thread_id, author_id, body) select t.id, ?, 'b' from comment_thread t where t.project_id = ?")
                .param(uid).param(p).update();
    }

    @Test
    void aThreadTakesItsItemsProjectAndTypeAndACommentItsThreadsProject() {
        long p = project("범위");
        long elsewhere = project("다른 곳");
        long uid = adminId();
        long item = jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, created_by, updated_by)
                values (?, 'PROGRAM', 'K1', 'n', '00000001', ?, ?) returning id""").param(p).param(uid).param(uid).query(Long.class).single();

        // a writer that names the wrong project gets the item's
        long thread = jdbc.sql("insert into comment_thread (project_id, item_id, created_by) values (?, ?, ?) returning id")
                .param(elsewhere).param(item).param(uid).query(Long.class).single();
        long comment = jdbc.sql("insert into comment (thread_id, author_id, body) values (?, ?, '확인') returning id")
                .param(thread).param(uid).query(Long.class).single();

        assertThat(jdbc.sql("select project_id || ' ' || item_type from comment_thread where id = ?").param(thread).query(String.class).single())
                .isEqualTo(p + " " + ItemType.PROGRAM.name());
        assertThat(jdbc.sql("select project_id from comment where id = ?").param(comment).query(Long.class).single()).isEqualTo(p);
    }

    @Test
    void openCountsReadTheListsOpenThreadsByProjectAndType() {
        String plan = tx.execute(status -> {
            status.setRollbackOnly();
            long p = project("건수 계획");
            itemsWithOpenThreads(p, 3_000);
            itemsWithOpenThreads(project("다른 프로젝트"), 6_000);
            jdbc.sql("analyze item").update();
            jdbc.sql("analyze comment_thread").update();
            jdbc.sql("analyze comment").update();
            jdbc.sql("set local enable_seqscan = off").update();
            return String.join("\n", jdbc.sql("explain (costs off) " + CommentRepository.OPEN_COUNTS_SQL)
                    .param(p).param(ItemType.SCREEN.name()).query(String.class).list());
        });
        assertThat(plan).as(plan).containsPattern("on comment_thread_open[^\\n]*\\n\\s*(Recheck|Index) Cond: \\(\\(project_id = [^\\n]*item_type = ");
    }
}
