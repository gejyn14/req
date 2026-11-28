package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.Row;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import req.auth.Role;
import req.meta.ItemType;
import req.support.TestResponse;
import req.support.TestSession;

/** F38: the header found under a title, a new row without 이름 refused, and the refused rows handed back as a workbook. */
class ImportHeaderAndErrorsTest extends ImportFixture {

    @BeforeEach
    void setUp() {
        setUpProject();
    }

    @Test
    void aTitleAboveTheHeader_theHeaderIsFoundInTheFirstFiveRowsAndTheDataFollowsIt() {
        ImportUpload up = imports.upload(admin, project, ItemType.SCREEN, file(xlsx(row("2026년 화면 목록"), row(), row("작성: 회계팀"),
                row("화면ID", "화면명", "화면유형"), row("IH01", "가", "조회"))));
        assertThat(up.suggested().headerRow()).isEqualTo(4);
        assertThat(up.suggested().dataStartRow()).isEqualTo(5);
        assertThat(up.suggested().mapping()).containsExactly(map(0, "code"), map(1, "name"), map(2, "fields.screen_type"));

        // past row 5 the title is all there is: nothing suggested from labels
        ImportUpload deep = imports.upload(admin, project, ItemType.SCREEN, file(xlsx(row("제목"), row(), row(), row(), row(), row(),
                row("화면ID", "화면명"), row("IH02", "나"))));
        assertThat(deep.suggested()).isNull();
    }

    @Test
    void the전체화면목록Preset_findsItsHeaderUnderATitleToo() {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("W2C 화면 목록"), row("팀명", "화면번호", "업무번호", "화면명"),
                row("회계팀", "IH31", "0101", "가")));
        ImportRequest r = imports.preset(admin, up, ImportPresets.WINGS_SCREEN_LIST, 0);
        assertThat(r.headerRow()).isEqualTo(2);
        assertThat(r.dataStartRow()).isEqualTo(3);
        assertThat(r.mapping()).containsExactly(map(1, "code"), map(2, "fields.job_no"), map(3, "name"));

        UUID plain = upload(admin, ItemType.SCREEN, xlsx(row("화면번호", "화면명"), row("IH32", "나")));
        assertThat(imports.preset(admin, plain, ImportPresets.WINGS_SCREEN_LIST, 0).headerRow()).as("row 1 as before").isEqualTo(1);
    }

    @Test
    void aNewRowWithoutAName_isAnError_andAnUpdateMayLeaveTheNameOut() {
        long kept = create(ItemType.SCREEN, Map.of("code", "IH10", "name", "있는 화면"));
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명"), row("IH11", "  "), row("IH10", null), row("IH12", "새 화면")));
        ImportPreview p = imports.preview(admin, up, req(ItemType.SCREEN, map(0, "code"), map(1, "name")));
        assertThat(actions(p)).containsExactly("ERROR", "SKIP", "CREATE");
        assertThat(rowAt(p, 2).errors()).singleElement().satisfies(e -> {
            assertThat(e.target()).isEqualTo("name");
            assertThat(e.code()).isEqualTo("NAME_REQUIRED");
            assertThat(e.message()).isEqualTo("이름이 비어 있습니다. 새 행에는 이름이 있어야 합니다.");
        });
        assertThat(items.get(kept).name()).isEqualTo("있는 화면");
    }

    @Test
    void theRowsLeftOut_comeBackAsAWorkbook_withTheHeaderTheirCellsAndWhy_toTheUploaderOnly() throws Exception {
        TestSession ba = user(Role.BA, "IHE");
        long p = jdbc.sql("select min(id) from project").query(Long.class).single();
        String tag = UUID.randomUUID().toString().substring(0, 5);
        TestResponse up = ba.upload("/api/projects/" + p + "/imports?type=SCREEN", "file", "회계 화면.xlsx", xlsx(row("화면 목록"),
                row("화면ID", "화면명", "화면유형", "비고"), row("A" + tag, "가", "조회", "x"), row("B" + tag, null, "조회", "y"),
                row("C" + tag, "다", "검색", null)));
        String id = up.json().path("importId").asString();
        assertThat(up.json().path("suggested").path("headerRow").asInt()).isEqualTo(2);
        Map<String, Object> body = Map.of("sheet", 0, "headerRow", 2, "dataStartRow", 3, "type", "SCREEN",
                "mapping", List.of(Map.of("col", 0, "target", "code"), Map.of("col", 1, "target", "name"),
                        Map.of("col", 2, "target", "fields.screen_type")), "matchOnCode", true, "createMissing", true);
        TestResponse done = ba.post("/api/imports/" + id + "/commit", body);
        assertThat(done.status()).isEqualTo(200);
        assertThat(done.json().path("summary").path("create").asInt()).isEqualTo(1);
        String file = done.json().path("errorFile").asString();
        assertThat(file).isNotBlank();

        TestResponse got = ba.get("/api/imports/" + file + "/file");
        assertThat(got.status()).isEqualTo(200);
        assertThat(got.header("Content-Disposition")).contains("filename*=UTF-8''").contains(java.net.URLEncoder.encode("오류 행", "UTF-8")
                .replace("+", "%20"));
        List<List<String>> rows;
        try (ReadableWorkbook wb = new ReadableWorkbook(new ByteArrayInputStream(got.body()))) {
            rows = wb.getFirstSheet().read().stream().map(ImportHeaderAndErrorsTest::texts).toList();
        }
        assertThat(rows).containsExactly(
                List.of("화면ID", "화면명", "화면유형", "비고", "오류 이유"),
                List.of("B" + tag, "", "조회", "y", "4행: 화면명: 이름이 비어 있습니다. 새 행에는 이름이 있어야 합니다."),
                List.of("C" + tag, "다", "검색", "", "5행: 화면유형: 선택지에 없는 값입니다: 검색"));

        assertThat(user(Role.BA, "IHE").get("/api/imports/" + file + "/file").status()).isEqualTo(404);
        assertThat(ba.post("/api/imports/" + id + "/commit", body).status()).isEqualTo(404); // the upload itself is gone
        assertThat(ba.post("/api/imports/" + file + "/preview", body).status()).as("the rows left out are a download, not an upload to import").isEqualTo(404);
        assertThat(ba.post("/api/imports/" + file + "/commit", body).status()).isEqualTo(404);
        assertThat(ba.get("/api/imports/" + file + "/file").status()).as("and still a download").isEqualTo(200);
    }

    private static List<String> texts(Row r) {
        return r.stream().map(c -> c == null ? "" : c.getText()).collect(Collectors.toList());
    }
}
