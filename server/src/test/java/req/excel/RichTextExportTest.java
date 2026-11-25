package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.meta.FieldType;
import req.meta.ItemType;
import req.template.TemplateService;

class RichTextExportTest extends ExportFixture {

    @Autowired TemplateService templates;

    @Test
    void aRichTextFieldExportsItsText() {
        setUpProject();
        String field = "fields." + templates.addField(admin, project, ItemType.SCREEN, "본문", FieldType.RICH_TEXT, Map.of(), false, null).key();
        Map<String, Object> table = Map.of("type", "table", "content", List.of(Map.of("type", "tableRow", "content", List.of(
                Map.of("type", "tableCell", "content", List.of(Map.of("type", "paragraph", "content", List.of(Map.of("type", "text", "text", "한도"))))),
                Map.of("type", "tableCell", "content", List.of(Map.of("type", "paragraph", "content", List.of(Map.of("type", "text", "text", "1회")))))))));
        long id = item(ItemType.SCREEN, Map.of("name", "계좌조회", field, Map.of("doc", Map.of("type", "doc", "content", List.of(
                Map.of("type", "heading", "attrs", Map.of("level", 1), "content", List.of(Map.of("type", "text", "text", "제목"))), table)))));
        long plain = item(ItemType.SCREEN, Map.of("name", "붙여넣은 화면", field, "한 줄\n두 줄"));

        var rows = read(export(ItemType.SCREEN, List.of(id, plain), "name", field));
        assertThat(texts(rows.get(0))).containsExactly("화면명", "본문");
        assertThat(texts(rows.get(1))).containsExactly("계좌조회", "제목\n한도\t1회");
        assertThat(texts(rows.get(2))).containsExactly("붙여넣은 화면", "한 줄\n두 줄");
    }
}
