package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import tools.jackson.databind.JsonNode;

/**
 * A child list under one parent (화면 IO 항목 of one 화면) counts the comments and files of its own items only: with
 * 20,000 children in the project, counts of the whole type were 255 KB on a list of 10 rows.
 */
class ChildListCountsTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal adminUser() {
        return directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
    }

    private long create(long p, NewItem n) {
        BatchResult r = items.apply(adminUser(), p, new Batch(List.of(n), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    /** An open thread on the row with one comment, and one file: what the list counts. */
    private void commentAndFile(long p, long item) {
        long uid = adminUser().id();
        long thread = jdbc.sql("insert into comment_thread (project_id, item_id, created_by) values (?, ?, ?) returning id")
                .param(p).param(item).param(uid).query(Long.class).single();
        jdbc.sql("insert into comment (thread_id, author_id, body) values (?, ?, '확인')").param(thread).param(uid).update();
        jdbc.sql("insert into blob_file (sha256, size) values (repeat('c', 64), 1) on conflict do nothing").update();
        jdbc.sql("""
                insert into attachment (project_id, item_id, sha256, file_name, content_type, size, uploaded_by)
                values (?, ?, repeat('c', 64), 'a.png', 'image/png', 1, ?)""").param(p).param(item).param(uid).update();
    }

    private static List<Long> keys(JsonNode counts) {
        List<Long> out = new ArrayList<>();
        counts.propertyNames().forEach(k -> out.add(Long.parseLong(k)));
        return out;
    }

    @Test
    void aChildListUnderOneParentCountsOnlyItsOwnChildren() {
        long p = projects.createProject("C" + uniqueLogin().substring(1, 9), "하위 건수", null);
        long a = create(p, new NewItem(ItemType.SCREEN, null, null, Map.of("name", "가")));
        long b = create(p, new NewItem(ItemType.SCREEN, null, null, Map.of("name", "나")));
        long ofA = create(p, new NewItem(ItemType.SCREEN_IO, a, null, Map.of("name", "가의 항목")));
        long ofB = create(p, new NewItem(ItemType.SCREEN_IO, b, null, Map.of("name", "나의 항목")));
        commentAndFile(p, ofA);
        commentAndFile(p, ofB);

        TestResponse underA = admin().get("/api/projects/" + p + "/items?type=SCREEN_IO&parent=" + a);
        assertThat(underA.status()).isEqualTo(200);
        assertThat(underA.json().path("items")).hasSize(1);
        assertThat(keys(underA.json().path("commentCounts"))).containsExactly(ofA);
        assertThat(keys(underA.json().path("attachmentCounts"))).containsExactly(ofA);
        assertThat(underA.json().path("commentCounts").path(String.valueOf(ofA)).path("_row").asInt()).isEqualTo(1);
        assertThat(underA.json().path("attachmentCounts").path(String.valueOf(ofA)).asInt()).isEqualTo(1);

        // The whole type (the 화면 IO 항목 list of the project) still counts every child.
        TestResponse all = admin().get("/api/projects/" + p + "/items?type=SCREEN_IO");
        assertThat(keys(all.json().path("commentCounts"))).containsExactlyInAnyOrder(ofA, ofB);
        assertThat(keys(all.json().path("attachmentCounts"))).containsExactlyInAnyOrder(ofA, ofB);
    }
}
