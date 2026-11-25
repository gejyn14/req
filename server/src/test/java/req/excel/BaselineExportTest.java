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

    @Test
    void aBaselineExportRefusesLiveCountsAndAnotherProjectsBaseline() {
        long b = baseline("현행 기준선");
        assertThat(export(b, List.of(), "code", "count:comments").json().path("code").asString()).isEqualTo("INVALID_COLUMN");

        long other = projects.createProject("Y" + UUID.randomUUID().toString().substring(0, 8), "다른", null);
        long foreign = api.post("/api/projects/" + other + "/baselines", Map.of("name", "남의 기준선")).json().path("id").asLong();
        assertThat(export(foreign, List.of(), "code").status()).isEqualTo(404);
    }
}
