package req.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;
import req.project.ProjectService;
import req.support.IntegrationTest;

/**
 * A comment search that most comments match (one or two characters, which no trigram index can serve) walks the
 * project's own live comments newest first and stops at the limit: before, it walked every project's comments (111 ms
 * with ten projects, the newest in other projects).
 */
class CommentSearchScopeTest extends IntegrationTest {

    @Autowired ProjectService projects;
    @Autowired TransactionTemplate tx;

    private long project() {
        return projects.createProject("M" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(), "댓글 검색", null);
    }

    /** One item with a thread of {@code n} comments that all contain 메모. */
    private void comments(long p, int n) {
        long uid = jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
        long item = jdbc.sql("""
                insert into item (project_id, item_type, code, name, sort_key, created_by, updated_by)
                values (?, 'SCREEN', 'M1', 'n', '00000001', ?, ?) returning id""").param(p).param(uid).param(uid).query(Long.class).single();
        long thread = jdbc.sql("insert into comment_thread (project_id, item_id, created_by) values (?, ?, ?) returning id")
                .param(p).param(item).param(uid).query(Long.class).single();
        jdbc.sql("insert into comment (thread_id, author_id, body) select ?, ?, '메모 ' || g from generate_series(1, ?) g")
                .param(thread).param(uid).param(n).update();
    }

    @Test
    void aShortSearchWalksTheProjectsOwnCommentsNewestFirst() {
        String plan = tx.execute(status -> {
            status.setRollbackOnly();
            long p = project();
            comments(p, 3_000);
            comments(project(), 30_000); // newer, in another project
            jdbc.sql("analyze item").update();
            jdbc.sql("analyze comment_thread").update();
            jdbc.sql("analyze comment").update();
            jdbc.sql("set local enable_seqscan = off").update();
            List<String> lines = jdbc.sql("explain (costs off) " + SearchRepository.shortCommentSql(Set.of(), 50)).param(p).param("%메모%")
                    .query(String.class).list();
            return String.join("\n", lines);
        });
        // The rolled-back comments stay in the trigram index until a VACUUM and double what the planner expects a
        // trigram search to cost: SearchServiceTest.commentSearchCanUseTheTrigramIndex, run soon after, then started
        // from the project's threads instead.
        jdbc.sql("vacuum (parallel 0) comment").update();
        assertThat(plan).as(plan).containsPattern("Index Scan Backward using comment_project on comment c\\n\\s*Index Cond: \\(project_id = ");
        assertThat(plan).as(plan).doesNotContain("comment_pkey");
    }
}
