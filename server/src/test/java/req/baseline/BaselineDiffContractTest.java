package req.baseline;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import req.baseline.BaselineDiff.ChildChange;
import req.baseline.BaselineDiff.DiffState;
import req.baseline.BaselineDiff.LinkChange;
import req.baseline.BaselineLabels.FrozenNames;
import req.baseline.ListChanges.Mark;
import req.baseline.ListChanges.RowChange;
import req.doc.BlockDiff.Block;
import req.doc.BlockDiff.Change;
import req.doc.BlockDiff.Edit;
import req.doc.BlockDiff.Kind;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.meta.FieldType;
import req.meta.ItemType;
import req.meta.LinkType;
import req.template.FieldDef;
import req.template.ResolvedTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.json.JsonMapper;

/**
 * Ties {@link BaselineDiff} and {@link ListChanges} to the 기준선 비교 tab and the list's 비교 through one checked-in file,
 * {@code web/src/baseline/diffStates.json}: one diff per {@link DiffState} as the server writes it (the changed one with a
 * document), every mark and block kind, and a list's changes. The web test (web/src/baseline/BaselineCompare.test.tsx) renders
 * each, so a state renamed or added on one side fails a test. To regenerate after an intended change:
 * {@code DIFF_FIXTURE_WRITE=1 ./gradlew :server:test --tests req.baseline.BaselineDiffContractTest}.
 */
class BaselineDiffContractTest {

    private static final Path FILE = Path.of("../web/src/baseline/diffStates.json");
    private static final JsonMapper JSON = JsonMapper.builder().enable(SerializationFeature.INDENT_OUTPUT).build();

    private static ItemDto screen(String name, String menu) {
        return new ItemDto(41, ItemType.SCREEN, "SCR-0041", name, 3L, null, "CURRENT", null, "작성중", null, "a0",
                Map.of("menu_path", menu), 2, 1, 1, Instant.parse("2026-11-25T01:00:00Z"));
    }

    private static ItemDto io(long id, String code, String name, String dataType) {
        return new ItemDto(id, ItemType.SCREEN_IO, code, name, 3L, null, "CURRENT", null, null, 41L, "b" + id, Map.of("data_type", dataType), 1, 1, 1,
                Instant.parse("2026-11-25T01:00:00Z"));
    }

    private static Map<String, Object> generate() {
        var baseline = new BaselineView(7, "현행 기준선", new BaselineView.Stage(1, "현행 확정"), null, new BaselineView.UserRef(1, "관리자"),
                Instant.parse("2026-11-25T00:00:00Z"), 120, 300, 40);
        var template = new ResolvedTemplate(ItemType.SCREEN, 3, List.of("작성중", "검토중"),
                List.of(new FieldDef("menu_path", "메뉴 경로", FieldType.TEXT, Map.of(), false, null)), false);
        var names = new FrozenNames(Map.of(3L, "증거금"), Map.of(), Map.of());
        ItemDto before = screen("계좌조회", "증거금 > 조회");
        Map<DiffState, BaselineDiff> diffs = new LinkedHashMap<>();
        var document = new DocumentDiff(true, true, List.of(
                new Edit(Change.CHANGED, new Block(Kind.PARAGRAPH, 0, "계좌번호로 조회한다."), new Block(Kind.PARAGRAPH, 0, "계좌번호나 고객번호로 조회한다.")),
                new Edit(Change.ADDED, null, new Block(Kind.TABLE_ROW, 0, "고객번호 | 9자리")),
                new Edit(Change.REMOVED, new Block(Kind.HEADING, 2, "제약"), null)), true);
        var ioTemplate = new ResolvedTemplate(ItemType.SCREEN_IO, 2, List.of(),
                List.of(new FieldDef("data_type", "데이터 타입", FieldType.TEXT, Map.of(), false, null)), false);
        var children = List.of(
                new ChildChange(51, Mark.CHANGED, io(51, "ORD_NO", "주문번호", "CHAR(10)"), io(51, "ORD_NO", "주문번호", "CHAR(12)"), List.of("fields.data_type")),
                new ChildChange(52, Mark.ADDED, null, io(52, "ORD_DT", "주문일자", "DATE"), List.of()));
        var links = List.of(new LinkChange(61, Mark.ADDED, LinkType.USES, true, new ItemLabel(7, ItemType.PROGRAM, "PGM-0007", "주문 조회"), false, true),
                new LinkChange(62, Mark.REMOVED, LinkType.TESTS, true, new ItemLabel(8, ItemType.UNIT_TEST, "UT-0008", "주문 조회 시험"), true, false));
        diffs.put(DiffState.SAME, new BaselineDiff(baseline, DiffState.SAME, before, before, List.of(), template, names, List.of(), null, ioTemplate,
                List.of(), List.of()));
        diffs.put(DiffState.CHANGED, new BaselineDiff(baseline, DiffState.CHANGED, before, screen("위탁계좌조회", "증거금 > 조회"), List.of("name"),
                template, names, List.of(), document, ioTemplate, children, links));
        diffs.put(DiffState.ADDED_SINCE, new BaselineDiff(baseline, DiffState.ADDED_SINCE, null, before, List.of(), template, names, List.of(), null,
                ioTemplate, List.of(), List.of()));
        diffs.put(DiffState.REMOVED_SINCE, new BaselineDiff(baseline, DiffState.REMOVED_SINCE, before, null, List.of(), template, names, List.of(),
                null, ioTemplate, List.of(), List.of()));
        var scoped = new BaselineView(8, "결제 현행 확정", new BaselineView.Stage(1, "현행 확정"), List.of(new BaselineView.BizRef(5, "결제")),
                new BaselineView.UserRef(1, "관리자"), Instant.parse("2026-11-26T00:00:00Z"), 30, 12, 4);
        diffs.put(DiffState.OUTSIDE, new BaselineDiff(scoped, DiffState.OUTSIDE, null, before, List.of(), template, names, List.of(), null,
                ioTemplate, List.of(), List.of()));
        var root = new LinkedHashMap<String, Object>();
        root.put("states", Arrays.stream(DiffState.values()).map(Enum::name).toList());
        root.put("diffs", diffs.values());
        root.put("marks", Arrays.stream(ListChanges.Mark.values()).map(Enum::name).toList());
        root.put("blockKinds", Arrays.stream(Kind.values()).map(Enum::name).toList());
        root.put("changes", new ListChanges(baseline, null, List.of(
                new RowChange(41, Mark.CHANGED, List.of("name", "fields.menu_path"), true, true, 2, 2),
                new RowChange(42, Mark.REMOVED, List.of(), false, false, 0, 0),
                new RowChange(43, Mark.ADDED, List.of(), false, false, 0, 0),
                new RowChange(44, Mark.CHANGED, List.of(), false, false, 1, 0),
                new RowChange(45, Mark.OUTSIDE, List.of(), false, false, 0, 0)), List.of(screen("지운 화면", "증거금 > 삭제"))));
        return root;
    }

    @Test
    void theCheckedInFileHoldsOneDiffPerStateAsTheServerWritesIt() throws Exception {
        if ("1".equals(System.getenv("DIFF_FIXTURE_WRITE"))) Files.writeString(FILE, JSON.writeValueAsString(generate()) + "\n");
        assertThat(FILE).as("run with DIFF_FIXTURE_WRITE=1 to write it").exists();
        JsonNode expected = JSON.readTree(Files.readString(FILE));
        JsonNode actual = JSON.readTree(JSON.writeValueAsString(generate()));
        assertThat(expected.get("states")).isEqualTo(actual.get("states"));
        assertThat(expected.get("diffs")).isEqualTo(actual.get("diffs"));
        assertThat(expected.get("marks")).isEqualTo(actual.get("marks"));
        assertThat(expected.get("blockKinds")).isEqualTo(actual.get("blockKinds"));
        assertThat(expected.get("changes")).isEqualTo(actual.get("changes"));
    }
}
