package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.item.Batch;
import req.item.FieldEdit;
import req.meta.ItemType;
import req.meta.LinkType;
import req.support.TestResponse;
import req.support.TestSession;
import req.template.TemplateService;

/** A list exported as of a 기준선: the copy's rows, read with the names and labels frozen when it was taken. */
class BaselineExportTest extends ExportFixture {

    @Autowired TemplateService templates;

    private TestSession api;
    private long mg;

    @BeforeEach
    void setUp() {
        setUpProject();
        api = admin();
        mg = projects.createBiz(project, "BL", "증거금").id(); // not MG: DevSeedTest counts the MG 업무 in every project
    }

    private long baseline(String name) {
        TestResponse r = api.post("/api/projects/" + project + "/baselines", Map.of("name", name));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json().path("id").asLong();
    }

    private TestResponse export(long baseline, List<Long> ids, String... columns) {
        return api.post("/api/projects/" + project + "/export",
                Map.of("type", "SCREEN", "itemIds", ids, "columns", List.of(columns), "baselineId", baseline));
    }

    @Test
    void theExportOfABaselineListHasItsRowsWithTheFrozenNamesAndLabels() {
        long s = item(ItemType.SCREEN, Map.of("name", "계좌조회", "biz", "증거금", "fields.menu_path", "증거금 > 조회"));
        long program = item(ItemType.PROGRAM, Map.of("code", "PGM-1", "biz", "증거금"));
        link(LinkType.USES, s, program);
        long b = baseline("현행 기준선");

        items.apply(admin, project, new Batch(List.of(), List.of(new FieldEdit(s, "name", "위탁계좌조회")), List.of(), List.of(), List.of()));
        items.apply(admin, project, new Batch(List.of(), List.of(new FieldEdit(program, "code", "PGM-2")), List.of(), List.of(), List.of()));
        projects.updateBiz(project, mg, "위탁증거금", null);
        templates.updateField(admin, project, ItemType.SCREEN, "menu_path", "메뉴", Map.of(), false);
        long added = item(ItemType.SCREEN, Map.of("name", "새 화면", "biz", "위탁증거금"));

        TestResponse r = export(b, List.of(s, added), "code", "name", "biz", "fields.menu_path", "link:USES:out");
        assertThat(r.status()).isEqualTo(200);
        var rows = read(r.body());
        assertThat(texts(rows.get(0))).containsExactly("화면ID", "화면명", "업무", "메뉴 경로", "사용");
        assertThat(rows).hasSize(2);
        assertThat(texts(rows.get(1)).subList(1, 5)).containsExactly("계좌조회", "증거금", "증거금 > 조회", "PGM-1");
    }

    private TestResponse compared(Long at, Map<String, Object> compare, List<Long> ids, String... columns) {
        Map<String, Object> body = new java.util.HashMap<>(Map.of("type", "SCREEN", "itemIds", ids, "columns", List.of(columns), "compare", compare));
        if (at != null) body.put("baselineId", at);
        return api.post("/api/projects/" + project + "/export", body);
    }

    /** B1: 무엇이 바뀌었나 as a sheet: each row's 추가, 삭제 or 변경 and what changed, a row only the other point has read from it. */
    @Test
    void theListComparedWithABaselineExportsEachRowsMarkAndWhatChanged() {
        long same = item(ItemType.SCREEN, Map.of("name", "그대로", "biz", "증거금"));
        long renamed = item(ItemType.SCREEN, Map.of("name", "계좌조회", "biz", "증거금"));
        long removed = item(ItemType.SCREEN, Map.of("name", "지울 화면", "biz", "증거금", "fields.menu_path", "증거금 > 삭제"));
        long program = item(ItemType.PROGRAM, Map.of("code", "PGM-1", "biz", "증거금"));
        long b = baseline("현행 기준선");
        items.apply(admin, project, new Batch(List.of(), List.of(new FieldEdit(renamed, "name", "위탁계좌조회"), new FieldEdit(renamed,
                "fields.menu_path", "증거금 > 조회")), List.of(), List.of(), List.of()));
        item(ItemType.SCREEN_IO, renamed, Map.of("name", "계좌번호", "fields.io", "입력"));
        link(LinkType.USES, renamed, program);
        delete(removed);
        long added = item(ItemType.SCREEN, Map.of("name", "새 화면", "biz", "증거금"));

        TestResponse now = compared(null, Map.of("against", b), List.of(same, renamed, added, removed), "change:mark", "change:cells", "name",
                "fields.menu_path", "count:comments");
        assertThat(now.status()).as(now.json().toString()).isEqualTo(200);
        var rows = read(now.body());
        assertThat(texts(rows.get(0))).containsExactly("비교", "바뀐 곳", "화면명", "메뉴 경로", "댓글");
        assertThat(rows).hasSize(5);
        assertThat(texts(rows.get(1)).subList(0, 3)).containsExactly("", "", "그대로");
        assertThat(texts(rows.get(2)).subList(0, 4)).containsExactly("변경", "화면명, 메뉴 경로, 화면 IO 항목 1건, 연결 1건", "위탁계좌조회", "증거금 > 조회");
        assertThat(texts(rows.get(3)).subList(0, 3)).containsExactly("추가", "", "새 화면");
        assertThat(texts(rows.get(4)).subList(0, 4)).containsExactly("삭제", "", "지울 화면", "증거금 > 삭제");

        var atBaseline = read(compared(b, Map.of(), List.of(renamed, added), "change:mark", "name").body());
        assertThat(texts(atBaseline.get(1))).containsExactly("변경", "계좌조회");
        assertThat(texts(atBaseline.get(2))).containsExactly("추가", "새 화면");

        assertThat(compared(null, Map.of(), List.of(), "name").json().path("code").asString()).isEqualTo("SAME_POINT");
        assertThat(export(b, List.of(), "change:mark").json().path("code").asString()).as("no 비교 without a compare").isEqualTo("INVALID_COLUMN");
    }

    @Test
    void aBaselineExportRefusesLiveCountsAndAnotherProjectsBaseline() {
        long b = baseline("현행 기준선");
        assertThat(export(b, List.of(), "code", "count:comments").json().path("code").asString()).isEqualTo("INVALID_COLUMN");

        long other = projects.createProject("Y" + UUID.randomUUID().toString().substring(0, 8), "다른", null);
        long foreign = api.post("/api/projects/" + other + "/baselines", Map.of("name", "남의 기준선")).json().path("id").asLong();
        assertThat(export(foreign, List.of(), "code").status()).isEqualTo(404);
    }
}
