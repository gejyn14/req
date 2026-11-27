package req.item;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.meta.FieldType;
import req.meta.ItemType;
import req.project.ProjectService;
import req.search.SearchService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

/** A RICH_TEXT field through the batch: what a paste, the editor, search and history see of it. */
class RichTextBodyTest extends IntegrationTest {

    private static final byte[] PNG = HexFormat.of().parseHex(
            "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f0005000201"
                    + "e5272ade0000000049454e44ae426082");

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired SearchService search;
    @Autowired UserDirectory directory;

    private UserPrincipal admin;
    private long p;
    private String field;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = newProject();
        field = "fields." + templates.addField(admin, p, ItemType.SCREEN, "본문", FieldType.RICH_TEXT, Map.of(), false, null).key();
    }

    private long newProject() {
        return projects.createProject("R" + UUID.randomUUID().toString().substring(0, 8), "리치텍스트", null);
    }

    private long screen(long project, String name) {
        BatchResult r = items.apply(admin, project, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null, Map.of("name", name))),
                List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private BatchResult edit(long id, Object value) {
        return items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of()));
    }

    private Object stored(long id) {
        return items.get(id).fields().get(field.substring("fields.".length()));
    }

    private static Map<String, Object> node(String type, Object... content) {
        Map<String, Object> n = new LinkedHashMap<>();
        n.put("type", type);
        if (content.length > 0) n.put("content", List.of(content));
        return n;
    }

    private static Map<String, Object> p(String s) {
        return node("paragraph", Map.of("type", "text", "text", s));
    }

    private static Map<String, Object> image(long attachmentId) {
        return Map.of("type", "image", "attrs", Map.of("src", "attachment:" + attachmentId));
    }

    private static Map<String, Object> sent(Object... blocks) {
        return Map.of("doc", node("doc", blocks), "text", "the client's text");
    }

    private long attach(long itemId) {
        TestResponse r = admin().upload("/api/items/" + itemId + "/attachments", "file", "화면.png", PNG);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json().path("id").asLong();
    }

    @Test
    void pastedPlainTextBecomesAParagraphPerLine() {
        long id = screen(p, "붙여넣기");
        assertThat(edit(id, "첫 줄\n둘째 줄").rejected()).isEmpty();
        assertThat(stored(id)).isEqualTo(Map.of("doc", node("doc", p("첫 줄"), p("둘째 줄")), "text", "첫 줄\n둘째 줄"));
        assertThat(jdbc.sql("select search_text from item where id = ?").param(id).query(String.class).single()).contains("첫 줄\n둘째 줄");
    }

    @Test
    void aDocIsStoredWithTheTextTheServerDerives() {
        long id = screen(p, "편집기");
        assertThat(edit(id, sent(node("heading", Map.of("type", "text", "text", "제목")), p("본문"))).rejected()).isEmpty();
        assertThat(((Map<?, ?>) stored(id)).get("text")).isEqualTo("제목\n본문");
    }

    @Test
    void aRefusedDocIsACellRejectionThatChangesNothing() {
        long id = screen(p, "거절");
        edit(id, "그대로");
        BatchResult r = edit(id, sent(node("iframe")));
        assertThat(r.rejected()).singleElement().satisfies(x -> {
            assertThat(x.field()).isEqualTo(field);
            assertThat(x.code()).isEqualTo("RICH_TEXT_NODE");
            assertThat(x.message()).isEqualTo("본문에 쓸 수 없는 요소입니다: iframe");
        });
        assertThat(((Map<?, ?>) stored(id)).get("text")).isEqualTo("그대로");
    }

    @Test
    void anImageShowsAFileOfTheSameItem() {
        long id = screen(p, "그림");
        long own = attach(id);
        assertThat(edit(id, sent(p("위"), image(own), p("아래"))).rejected()).isEmpty();
        assertThat(((Map<?, ?>) stored(id)).get("text")).isEqualTo("위\n아래");

        long ofOther = attach(screen(p, "다른 화면"));
        long elsewhere = attach(screen(newProject(), "다른 프로젝트"));
        TestResponse c = admin().post("/api/items/" + id + "/comments", Map.of("body", "댓글"));
        long comment = c.json().path("comments").get(0).path("id").asLong();
        long onComment = admin().upload("/api/comments/" + comment + "/attachments", "file", "댓글.png", PNG).json().path("id").asLong();
        for (long refused : List.of(ofOther, elsewhere, onComment, 999_999_999L)) {
            BatchResult r = edit(id, sent(image(own), image(refused)));
            assertThat(r.rejected()).as("attachment " + refused).singleElement().satisfies(x -> {
                assertThat(x.code()).isEqualTo("RICH_TEXT_IMAGE");
                assertThat(x.message()).isEqualTo("본문 이미지는 이 항목에 첨부된 파일이어야 합니다.");
            });
        }
        assertThat(((Map<?, ?>) stored(id)).get("text")).isEqualTo("위\n아래");

        BatchResult created = items.apply(admin, p, new Batch(List.of(new NewItem(ItemType.SCREEN, null, null,
                Map.of("name", "새 화면", field, sent(image(own))))), List.of(), List.of(), List.of(), List.of()));
        assertThat(created.rejected()).as("a new row has no files yet").singleElement()
                .satisfies(x -> assertThat(x.code()).isEqualTo("RICH_TEXT_IMAGE"));
    }

    @Test
    void searchFindsAWordInsideTheBody() {
        long id = screen(p, "검색 대상");
        String word = "Mg" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        edit(id, sent(node("bulletList", node("listItem", p("증거금 " + word + " 한도")))));
        var hits = search.search(p, word.toLowerCase(), Set.of(), 50).items();
        assertThat(hits).singleElement().satisfies(h -> {
            assertThat(h.item().id()).isEqualTo(id);
            assertThat(h.snippet()).contains(word);
        });
    }

    @Test
    void historyCarriesTheTextOfBothValues() {
        long id = screen(p, "이력");
        edit(id, "처음 본문");
        clock.advance(BatchRun.EDIT_WINDOW.plusSeconds(1)); // within it, the same person's edit of the field folds into one row
        edit(id, sent(p("바뀐 본문")));
        TestResponse r = admin().get("/api/items/" + id + "/history");
        assertThat(r.status()).isEqualTo(200);
        JsonNode last = null;
        for (JsonNode h : r.json()) if (field.equals(h.path("field").asString())) last = h;
        assertThat(last).isNotNull();
        assertThat(last.path("oldValue").path("text").asString()).isEqualTo("처음 본문");
        assertThat(last.path("newValue").path("text").asString()).isEqualTo("바뀐 본문");
    }
}
