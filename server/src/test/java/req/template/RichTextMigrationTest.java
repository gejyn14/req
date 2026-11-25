package req.template;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import tools.jackson.databind.json.JsonMapper;

/** Requirement bodies written as long text before the editor: what the migration makes of them. */
class RichTextMigrationTest extends IntegrationTest {

    @Autowired DataSource dataSource;
    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private long project;

    private long biz;

    private long item(UserPrincipal admin, ItemType type, String name) {
        Map<String, Object> values = type.kind() == ItemType.Kind.REQUIREMENT ? Map.of("name", name, "biz", biz) : Map.of("name", name);
        var r = items.apply(admin, project, new Batch(List.of(new NewItem(type, null, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    /** The project as one made before rich text: its requirement bodies are LONG_TEXT and hold strings. */
    private void asBefore(long id, String content) {
        jdbc.sql("update item set fields = jsonb_set(fields, '{content}', to_jsonb(?::text)) where id = ?").param(content).param(id).update();
    }

    private Object content(long id) {
        String json = jdbc.sql("select fields->'content' from item where id = ?").param(id).query(String.class).single();
        return JsonMapper.shared().readValue(json, Object.class);
    }

    private String fieldType(ItemType type) {
        return jdbc.sql("select f.field_type from template_field f join template t on t.id = f.template_id "
                + "where t.project_id = ? and t.item_type = ? and f.key = 'content'").param(project).param(type.name()).query(String.class).single();
    }

    private int version(ItemType type) {
        return jdbc.sql("select version from template where project_id = ? and item_type = ?").param(project).param(type.name())
                .query(Integer.class).single();
    }

    private String row(long id) {
        return jdbc.sql("select search_text || '|' || version || '|' || (select count(*) from item_history where item_id = ?) from item where id = ?")
                .param(id).param(id).query(String.class).single();
    }

    @Test
    void requirementBodiesBecomeDocumentsAndNothingElseChanges() throws Exception {
        UserPrincipal admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        project = projects.createProject("M" + UUID.randomUUID().toString().substring(0, 8), "옮기기", null);
        biz = projects.createBiz(project, "RTM", "옮기기 업무").id(); // not a seed code: DevSeedTest counts those across projects
        jdbc.sql("update template_field f set field_type = 'LONG_TEXT' from template t where t.id = f.template_id and t.project_id = ? "
                + "and t.item_type in ('BIZ_REQ', 'BA_REQ') and f.key = 'content'").param(project).update();
        long biz = item(admin, ItemType.BIZ_REQ, "증거금 요구");
        long ba = item(admin, ItemType.BA_REQ, "증거금 요건");
        long rich = item(admin, ItemType.BA_REQ, "이미 문서");
        long huge = item(admin, ItemType.BIZ_REQ, "아주 긴 본문");
        long screen = item(admin, ItemType.SCREEN, "화면");
        asBefore(biz, "첫 줄\n\n셋째 줄");
        asBefore(ba, "한 줄");
        asBefore(huge, "가".repeat(100_000));
        asBefore(screen, "화면 내용은 긴 글로 남는다");
        Map<String, Object> already = RichText.fromPlain("이미 문서");
        jdbc.sql("update item set fields = jsonb_set(fields, '{content}', ?::jsonb) where id = ?")
                .param(JsonMapper.shared().writeValueAsString(already)).param(rich).update();
        jdbc.sql("update item set search_text = lower(code || ' ' || name || ' ' || coalesce(fields->>'content', '')) where id in (?, ?)")
                .param(biz).param(ba).update();
        String bizRow = row(biz);
        String baRow = row(ba);
        int bizVersion = version(ItemType.BIZ_REQ);
        int screenVersion = version(ItemType.SCREEN);

        try (Connection c = dataSource.getConnection()) {
            RichTextMigration.run(c);
        }

        assertThat(fieldType(ItemType.BIZ_REQ)).isEqualTo("RICH_TEXT");
        assertThat(fieldType(ItemType.BA_REQ)).isEqualTo("RICH_TEXT");
        assertThat(fieldType(ItemType.SCREEN)).isEqualTo("LONG_TEXT");
        assertThat(version(ItemType.BIZ_REQ)).isEqualTo(bizVersion + 1);
        assertThat(version(ItemType.SCREEN)).isEqualTo(screenVersion);

        assertThat(content(biz)).isEqualTo(Map.of("text", "첫 줄\n\n셋째 줄", "doc", Map.of("type", "doc", "content", List.of(
                Map.of("type", "paragraph", "content", List.of(Map.of("type", "text", "text", "첫 줄"))),
                Map.of("type", "paragraph"),
                Map.of("type", "paragraph", "content", List.of(Map.of("type", "text", "text", "셋째 줄")))))));
        assertThat(content(ba)).isEqualTo(RichText.fromPlain("한 줄"));
        assertThat(content(rich)).isEqualTo(already);
        assertThat(content(huge)).as("too large for a body: left as it was").isEqualTo("가".repeat(100_000));
        assertThat(content(screen)).isEqualTo("화면 내용은 긴 글로 남는다");
        assertThat(row(biz)).as("search text, version and history").isEqualTo(bizRow);
        assertThat(row(ba)).isEqualTo(baRow);
        assertThat(items.get(biz).fields().get("content")).isEqualTo(content(biz));

        try (Connection c = dataSource.getConnection()) {
            RichTextMigration.run(c);
        }
        assertThat(version(ItemType.BIZ_REQ)).as("run again, it finds nothing to do").isEqualTo(bizVersion + 1);
        assertThat(content(biz)).isEqualTo(RichText.fromPlain("첫 줄\n\n셋째 줄"));
    }
}
