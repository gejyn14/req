package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.item.Batch;
import req.item.FieldEdit;
import req.meta.FieldType;
import req.meta.ItemType;
import req.template.TemplateService;

/** A spreadsheet holds a RICH_TEXT field as its text: an import reads text in and leaves a body whose text it already has. */
class RichTextImportTest extends ImportFixture {

    @Autowired TemplateService templates;

    private String field;

    @BeforeEach
    void setUp() {
        setUpProject();
        field = "fields." + templates.addField(admin, project, ItemType.SCREEN, "본문", FieldType.RICH_TEXT, Map.of(), false, null).key();
    }

    private ImportRequest request() {
        return req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, field));
    }

    private Object body(String code) {
        return byCode(ItemType.SCREEN, code).fields().get(field.substring("fields.".length()));
    }

    @Test
    void plainTextBecomesADocAndThePreviewShowsText() {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "본문"), row("AC0110", "전표입력", "첫 줄\n둘째 줄")));
        ImportPreview p = imports.preview(admin, up, request());
        assertThat(rowAt(p, 2).changes()).containsEntry(field, Arrays.asList(null, "첫 줄\n둘째 줄"));

        imports.commit(admin, up, request());
        Map<?, ?> v = (Map<?, ?>) body("AC0110");
        assertThat(v.get("text")).isEqualTo("첫 줄\n둘째 줄");
        assertThat(((Map<?, ?>) v.get("doc")).get("content")).asList().hasSize(2);
    }

    @Test
    void theSameTextLeavesAFormattedBodyAloneAndNewTextReplacesIt() {
        long id = create(ItemType.SCREEN, Map.of("code", "AC0110", "name", "전표입력"));
        Map<String, Object> heading = Map.of("type", "heading", "attrs", Map.of("level", 2), "content", List.of(Map.of("type", "text", "text", "굵은 제목")));
        items.apply(admin, project, new Batch(List.of(), List.of(new FieldEdit(id, field,
                Map.of("doc", Map.of("type", "doc", "content", List.of(heading))))), List.of(), List.of(), List.of()));

        UUID same = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "본문"), row("AC0110", "전표입력", "굵은 제목")));
        assertThat(actions(imports.preview(admin, same, request()))).containsExactly("SKIP");
        imports.commit(admin, same, request());
        assertThat(((Map<?, ?>) ((Map<?, ?>) body("AC0110")).get("doc")).get("content")).isEqualTo(List.of(heading));

        UUID changed = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "본문"), row("AC0110", "전표입력", "새 본문")));
        ImportPreview p = imports.preview(admin, changed, request());
        assertThat(rowAt(p, 2).changes()).containsExactly(Map.entry(field, List.of("굵은 제목", "새 본문")));
        imports.commit(admin, changed, request());
        assertThat(((Map<?, ?>) body("AC0110")).get("text")).isEqualTo("새 본문");
    }
}
