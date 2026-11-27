package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.meta.FieldType;
import req.meta.ItemType;
import req.meta.LinkType;
import req.template.FieldDef;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.json.JsonMapper;

/**
 * Ties {@link ExportColumns} to web/src/grid/columns.ts through one checked-in file,
 * {@code src/test/resources/export/columns.json}: the meta and template inputs, and the keys and labels buildColumns gives
 * for them. The web test (web/src/grid/columns.fixture.test.ts) feeds the same inputs to buildColumns and expects the same
 * columns, so a core label changed on one side fails a test. The inputs here must equal what the enums say.
 * To regenerate after an intended change: {@code EXPORT_FIXTURE_WRITE=1 ./gradlew :server:test --tests req.excel.ColumnsFixtureTest},
 * then run the web test and fix columns.ts if it now differs.
 */
class ColumnsFixtureTest {

    private static final Path FILE = Path.of("src/test/resources/export/columns.json");
    private static final JsonMapper JSON = JsonMapper.builder().enable(SerializationFeature.INDENT_OUTPUT).build();

    private record Case(ItemType type, boolean statuses, List<FieldDef> fields) {}

    private static FieldDef f(String key, String label, FieldType t, Long biz) {
        return new FieldDef(key, label, t, Map.of(), false, biz);
    }

    /** bizSelected is 7 in every case, so the 업무-added field (bizId 7) is among the columns, as on the client. */
    private static final List<Case> CASES = List.of(
            new Case(ItemType.SCREEN, true, List.of(f("screen_type", "화면유형", FieldType.SELECT, null), f("functions", "기능 구분", FieldType.MULTI_SELECT, null),
                    f("mg_only", "증거금 전용", FieldType.TEXT, 7L))),
            new Case(ItemType.SCREEN_IO, false, List.of(f("length", "길이", FieldType.NUMBER, null))),
            new Case(ItemType.TABLE_COLUMN, false, List.of(f("pk", "PK", FieldType.BOOLEAN, null))),
            new Case(ItemType.ENTITY_ATTR, false, List.of()),
            new Case(ItemType.ENTITY, true, List.of(f("description", "설명", FieldType.LONG_TEXT, null))),
            new Case(ItemType.TABLE, true, List.of()),
            new Case(ItemType.PROCESS, true, List.of(f("summary", "개요", FieldType.LONG_TEXT, null))),
            new Case(ItemType.PROGRAM, true, List.of()),
            new Case(ItemType.UNIT_TEST, true, List.of(f("tested_on", "수행일", FieldType.DATE, null))),
            new Case(ItemType.GOAL, true, List.of()),
            new Case(ItemType.BIZ_REQ, true, List.of()),
            new Case(ItemType.BA_REQ, true, List.of(f("priority", "우선순위", FieldType.SELECT, null))),
            new Case(ItemType.IT_REQ, true, List.of(f("category", "분류", FieldType.SELECT, null), f("content", "내용", FieldType.RICH_TEXT, null))));

    private static Map<String, Object> generate() {
        var root = new LinkedHashMap<String, Object>();
        root.put("bizSelected", 7);
        root.put("itemTypes", Arrays.stream(ItemType.values()).map(t -> {
            var m = new LinkedHashMap<String, Object>();
            m.put("code", t.name());
            m.put("label", t.label());
            m.put("kind", t.kind().name());
            m.put("parent", t.parent() == null ? null : t.parent().name());
            return m;
        }).toList());
        root.put("linkTypes", Arrays.stream(LinkType.values()).map(l -> {
            var m = new LinkedHashMap<String, Object>();
            m.put("code", l.name());
            m.put("forwardLabel", l.forwardLabel());
            m.put("reverseLabel", l.reverseLabel());
            m.put("lateral", l.lateral());
            m.put("pairs", l.allowedPairs().stream().map(p -> List.of(p.from().name(), p.to().name())).toList());
            return m;
        }).toList());
        var cases = new ArrayList<Map<String, Object>>();
        for (Case c : CASES) {
            var m = new LinkedHashMap<String, Object>();
            m.put("type", c.type().name());
            m.put("statuses", c.statuses());
            m.put("fields", c.fields().stream().map(fd -> {
                var o = new LinkedHashMap<String, Object>();
                o.put("key", fd.key());
                o.put("label", fd.label());
                o.put("type", fd.type().name());
                o.put("bizId", fd.bizId());
                return o;
            }).toList());
            var cols = new ArrayList<Map<String, String>>();
            ExportColumns.available(c.type(), c.fields(), c.statuses()).forEach((k, col) -> {
                var o = new LinkedHashMap<String, String>(); // Map.of's order changes from run to run, and with it the file
                o.put("key", k);
                o.put("label", col.label());
                cols.add(o);
            });
            m.put("columns", cols);
            cases.add(m);
        }
        root.put("cases", cases);
        return root;
    }

    @Test
    void theCheckedInFileMatchesWhatTheServerProduces() throws Exception {
        if ("1".equals(System.getenv("EXPORT_FIXTURE_WRITE"))) {
            Files.createDirectories(FILE.getParent());
            Files.writeString(FILE, JSON.writeValueAsString(generate()) + "\n");
        }
        JsonNode expected = JSON.readTree(Files.readString(FILE));
        JsonNode actual = JSON.readTree(JSON.writeValueAsString(generate()));
        // inputs first (the enums and the cases), then the columns, so a failure says which side moved
        assertThat(expected.get("itemTypes")).isEqualTo(actual.get("itemTypes"));
        assertThat(expected.get("linkTypes")).isEqualTo(actual.get("linkTypes"));
        assertThat(expected.get("cases").size()).isEqualTo(actual.get("cases").size());
        for (int i = 0; i < actual.get("cases").size(); i++) {
            assertThat(expected.get("cases").get(i).get("columns")).as(actual.get("cases").get(i).get("type").asString())
                    .isEqualTo(actual.get("cases").get(i).get("columns"));
        }
    }
}
