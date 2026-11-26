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
import req.baseline.BaselineDiff.DiffState;
import req.baseline.BaselineLabels.FrozenNames;
import req.item.ItemDto;
import req.meta.FieldType;
import req.meta.ItemType;
import req.template.FieldDef;
import req.template.ResolvedTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.SerializationFeature;
import tools.jackson.databind.json.JsonMapper;

/**
 * Ties {@link BaselineDiff} to the 기준선 비교 tab through one checked-in file, {@code web/src/baseline/diffStates.json}: one
 * diff per {@link DiffState} as the server writes it. The web test (web/src/baseline/BaselineCompare.test.tsx) renders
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

    private static Map<String, Object> generate() {
        var baseline = new BaselineView(7, "현행 기준선", new BaselineView.UserRef(1, "관리자"), Instant.parse("2026-11-25T00:00:00Z"), 120, 300);
        var template = new ResolvedTemplate(ItemType.SCREEN, 3, List.of("작성중", "검토중"),
                List.of(new FieldDef("menu_path", "메뉴 경로", FieldType.TEXT, Map.of(), false, null)), false);
        var names = new FrozenNames(Map.of(3L, "증거금"), Map.of(), Map.of());
        ItemDto before = screen("계좌조회", "증거금 > 조회");
        Map<DiffState, BaselineDiff> diffs = new LinkedHashMap<>();
        diffs.put(DiffState.SAME, new BaselineDiff(baseline, DiffState.SAME, before, before, List.of(), template, names, List.of()));
        diffs.put(DiffState.CHANGED, new BaselineDiff(baseline, DiffState.CHANGED, before, screen("위탁계좌조회", "증거금 > 조회"), List.of("name"),
                template, names, List.of()));
        diffs.put(DiffState.ADDED_SINCE, new BaselineDiff(baseline, DiffState.ADDED_SINCE, null, before, List.of(), template, names, List.of()));
        diffs.put(DiffState.REMOVED_SINCE, new BaselineDiff(baseline, DiffState.REMOVED_SINCE, before, null, List.of(), template, names, List.of()));
        var root = new LinkedHashMap<String, Object>();
        root.put("states", Arrays.stream(DiffState.values()).map(Enum::name).toList());
        root.put("diffs", diffs.values());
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
    }
}
