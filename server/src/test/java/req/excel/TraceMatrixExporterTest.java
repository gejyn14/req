package req.excel;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.dhatim.fastexcel.reader.Cell;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.common.ApiException;
import req.excel.TraceMatrixExporter.Filter;
import req.excel.TraceMatrixExporter.Request;
import req.excel.TraceMatrixExporter.RowKey;
import req.matrix.Gap;
import req.meta.ItemType;
import req.meta.LinkType;

/** The 요구사항추적표 workbook, read back: what the page showed, in its order, from a fresh build. */
class TraceMatrixExporterTest extends ExportFixture {

    private static final List<String> MATRIX_GROUPS = List.of("RFP 요구사항", "현업 요구사항", "", "", "BA 요구사항 · IT 요건", "", "", "엔터티", "화면", "프로세스명세서",
            "프로그램", "인터페이스", "테이블", "업무 규칙", "단위테스트");
    private static final List<String> MATRIX_LABELS = List.of("", "코드", "이름", "상태", "코드", "이름", "상태", "", "", "", "", "", "", "", "");

    @Autowired TraceMatrixExporter matrixExporter;

    private long mg;
    private long goal, h1, h2, b1, b2, screen, screen2, program, table, column, freeColumn, test;

    @BeforeEach
    void setUp() {
        setUpProject();
        mg = projects.createBiz(project, "MG", "증거금").id();
        goal = item(ItemType.GOAL, Map.of("code", "GOAL-1", "name", "목표", "biz", "MG"));
        h1 = item(ItemType.BIZ_REQ, Map.of("code", "REQ-H-1", "name", "현업 하나", "biz", "MG"));
        h2 = item(ItemType.BIZ_REQ, Map.of("code", "REQ-H-2", "name", "현업 둘", "biz", "MG"));
        b1 = item(ItemType.BA_REQ, Map.of("code", "REQ-B-1", "name", "BA 하나", "biz", "MG"));
        b2 = item(ItemType.BA_REQ, Map.of("code", "REQ-B-2", "name", "BA 둘", "biz", "MG"));
        screen = item(ItemType.SCREEN, Map.of("code", "SCR-1", "biz", "MG"));
        screen2 = item(ItemType.SCREEN, Map.of("code", "SCR-2", "biz", "MG"));
        program = item(ItemType.PROGRAM, Map.of("code", "PGM-1", "biz", "MG"));
        table = item(ItemType.TABLE, Map.of("code", "TBL-1", "biz", "MG"));
        column = item(ItemType.TABLE_COLUMN, table, Map.of("code", "COL-1", "name", "컬럼 하나", "origin", "신규"));
        freeColumn = item(ItemType.TABLE_COLUMN, table, Map.of("code", "COL-2", "name", "컬럼 둘", "origin", "신규"));
        test = item(ItemType.UNIT_TEST, Map.of("code", "UT-1", "biz", "MG"));
        link(LinkType.GOAL_REQ, goal, h1);
        link(LinkType.REFINES, h1, b1);
        link(LinkType.REQ_ITEM, b1, screen);
        link(LinkType.REQ_ITEM, b1, screen2);
        link(LinkType.REQ_ITEM, b1, program);
        link(LinkType.REQ_ITEM, b1, column);
        link(LinkType.TESTS, program, test);
    }

    @AfterEach
    void restoreClock() {
        clock.set(Instant.now());
    }

    private byte[] export(Request r) {
        var out = new ByteArrayOutputStream();
        try {
            matrixExporter.write(out, matrixExporter.plan(project, r));
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
        return out.toByteArray();
    }

    private static List<String> texts(List<List<Cell>> rows, int i) {
        return ExportFixture.texts(rows.get(i));
    }

    private static List<List<String>> body(List<List<Cell>> rows, int headerRows) {
        List<List<String>> out = new ArrayList<>();
        for (int i = headerRows; i < rows.size(); i++) out.add(ExportFixture.texts(rows.get(i)));
        return out;
    }

    @Test
    void theWorkbookIsTheMatrixThenOneSheetPerGapKindInThePagesOrder() {
        byte[] x = export(new Request(List.of(), Map.of(), null, List.of()));

        assertThat(sheetNames(x)).containsExactly("요구사항추적표", "BA 요구사항 없는 현업 요구사항", "산출물 없는 BA 요구사항", "산출물 없는 IT 요건",
                "해당 없음 (IT 요건)", "요구사항 없는 신규 항목", "해당 없음", "단위테스트 없는 변경·신규 항목", "필수 칸 빈 항목", "영향확인 필요");
        var matrix = read(x, 0);
        assertThat(texts(matrix, 1)).isEqualTo(MATRIX_GROUPS);
        assertThat(texts(matrix, 2)).isEqualTo(MATRIX_LABELS);
        assertThat(matrix).hasSize(3);
        String sheet = part(x, "xl/worksheets/sheet1.xml");
        assertThat(sheet).as("RFP 요구사항 and both requirements stay in view, under the header").contains("xSplit=\"7\"", "ySplit=\"3\"");
        assertThat(sheet).contains("<mergeCell ref=\"A2:A3\"/>", "<mergeCell ref=\"B2:D2\"/>", "<mergeCell ref=\"E2:G2\"/>");
        assertThat(ExportFixture.texts(read(x, 8).get(1))).containsExactly("유형", "코드", "이름", "구분", "업무", "상태");
    }

    @Test
    void theSheetAfterTheNewItemsListsTheGivenNotApplicableItemsWithWhyWhoAndWhen() {
        clock.set(Instant.parse("2026-11-25T01:02:00Z"));
        var r = admin().post("/api/projects/" + project + "/not-applicable", Map.of("itemIds", List.of(freeColumn), "reason", "기술 컬럼입니다"));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);

        byte[] x = export(new Request(List.of(), Map.of(Gap.NEW_WITHOUT_REQ, List.of(freeColumn)), null, List.of(freeColumn, screen)));

        assertThat(body(read(x, 5), 2)).as("set aside, it is no longer in the gap").isEmpty();
        assertThat(body(read(x, 4), 2)).as("not an IT 요건's").isEmpty();
        var sheet = read(x, 6);
        assertThat(texts(sheet, 0).get(0)).isEqualTo("해당 없음 · 요구사항 없는 신규 항목에서 뺀 항목 · 2026-11-25 10:02 기준 · 업무: 전체");
        assertThat(texts(sheet, 1)).containsExactly("유형", "코드", "이름", "구분", "업무", "상태", "해당 없음 사유", "처리한 사람", "처리 일시");
        assertThat(body(sheet, 2)).containsExactly(List.of("컬럼", "TBL-1 › COL-2", "컬럼 둘", "신규", "증거금", "", "기술 컬럼입니다", "관리자",
                "2026-11-25 10:02"));
    }

    @Test
    void rowsAreTheGivenKeysInTheGivenOrderAndKeysTheMatrixDoesNotHaveAreSkipped() {
        var rows = List.of(new RowKey(h2, null), new RowKey(999_999_998L, 999_999_999L), new RowKey(h1, b1), new RowKey(h1, b2),
                new RowKey(null, b2), new RowKey(h2, null));

        var matrix = read(export(new Request(rows, Map.of(), null, List.of())), 0);

        assertThat(body(matrix, 3)).containsExactly(
                List.of("", "REQ-H-2", "현업 둘", "작성중", "", "", "", "", "", "", "", "", "", "", ""),
                List.of("GOAL-1", "REQ-H-1", "현업 하나", "작성중", "REQ-B-1", "BA 하나", "작성중", "", "SCR-1 (변경)\nSCR-2 (변경)", "",
                        "PGM-1 (변경)", "", "TBL-1 › COL-1 (신규)", "", "UT-1 (현행)"),
                List.of("", "", "", "", "REQ-B-2", "BA 둘", "작성중", "", "", "", "", "", "", "", ""));
    }

    @Test
    void anItRequirementsRowAndItsOwn해당없음SheetFollowTheBaRows() {
        clock.set(Instant.parse("2026-11-25T01:02:00Z"));
        long it1 = item(ItemType.IT_REQ, Map.of("code", "REQ-IT-1", "name", "IT 하나", "biz", "MG"));
        long it2 = item(ItemType.IT_REQ, Map.of("code", "REQ-IT-2", "name", "IT 둘", "biz", "MG"));
        link(LinkType.GOAL_IT, goal, it1);
        link(LinkType.REQ_ITEM, it1, program);
        var r = admin().post("/api/projects/" + project + "/not-applicable", Map.of("itemIds", List.of(it2), "reason", "인프라 구성으로 충족"));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);

        byte[] x = export(new Request(List.of(new RowKey(null, b2), new RowKey(null, it1)), Map.of(), null, List.of(it2)));

        assertThat(body(read(x, 0), 3)).containsExactly(
                List.of("", "", "", "", "REQ-B-2", "BA 둘", "작성중", "", "", "", "", "", "", "", ""),
                List.of("GOAL-1", "", "", "", "REQ-IT-1", "IT 하나", "작성중", "", "", "", "PGM-1 (변경)", "", "", "", "UT-1 (현행)"));
        var sheet = read(x, 4);
        assertThat(texts(sheet, 0).get(0)).isEqualTo("해당 없음 · 산출물 없는 IT 요건에서 뺀 항목 · 2026-11-25 10:02 기준 · 업무: 전체");
        assertThat(body(sheet, 2)).containsExactly(List.of("IT 요건", "REQ-IT-2", "IT 둘", "", "증거금", "작성중", "인프라 구성으로 충족", "관리자",
                "2026-11-25 10:02"));
        assertThat(body(read(x, 6), 2)).as("not a 신규 항목's").isEmpty();
    }

    @Test
    void theFirstLineSaysWhenTheMatrixWasBuiltAndWhichFiltersThePageHad() {
        clock.set(Instant.parse("2026-11-25T01:02:00Z"));
        long wings = projects.createSystem(project, "WINGS+").id();

        byte[] filtered = export(new Request(List.of(), Map.of(), new Filter(mg, wings, "신규"), List.of()));
        byte[] all = export(new Request(List.of(), Map.of(), null, List.of()));

        assertThat(texts(read(filtered, 0), 0).get(0)).isEqualTo("요구사항추적표 · 2026-11-25 10:02 기준 · 업무: 증거금 · 현행 시스템: WINGS+ · 구분: 신규");
        assertThat(texts(read(filtered, 8), 0).get(0)).isEqualTo("필수 칸 빈 항목 · 2026-11-25 10:02 기준 · 업무: 증거금 · 현행 시스템: WINGS+");
        assertThat(texts(read(all, 0), 0).get(0)).isEqualTo("요구사항추적표 · 2026-11-25 10:02 기준 · 업무: 전체 · 구분: 전체");
    }

    @Test
    void theFirstLineLeavesTheCurrentSystemOutUntilTheProjectHasTwo() {
        clock.set(Instant.parse("2026-11-25T01:02:00Z"));
        assertThat(texts(read(export(new Request(List.of(), Map.of(), null, List.of())), 0), 0).get(0))
                .isEqualTo("요구사항추적표 · 2026-11-25 10:02 기준 · 업무: 전체 · 구분: 전체");

        projects.createSystem(project, "WINGS+");
        projects.createSystem(project, "신시스템");
        byte[] two = export(new Request(List.of(), Map.of(), null, List.of()));

        assertThat(texts(read(two, 0), 0).get(0)).isEqualTo("요구사항추적표 · 2026-11-25 10:02 기준 · 업무: 전체 · 현행 시스템: 전체 · 구분: 전체");
        assertThat(texts(read(two, 8), 0).get(0)).isEqualTo("필수 칸 빈 항목 · 2026-11-25 10:02 기준 · 업무: 전체 · 현행 시스템: 전체");
    }

    @Test
    void aGapSheetListsTheGivenIdsThatAreStillInThatGapInTheGivenOrder() {
        var gaps = Map.of(
                Gap.BIZ_WITHOUT_BA, List.of(h2, h1, 999_999_999L, h2),
                Gap.NEW_WITHOUT_REQ, List.of(freeColumn, column));

        byte[] x = export(new Request(List.of(), gaps, null, List.of()));

        assertThat(body(read(x, 1), 2)).containsExactly(List.of("현업 요구사항", "REQ-H-2", "현업 둘", "", "증거금", "작성중"));
        assertThat(body(read(x, 5), 2)).containsExactly(List.of("컬럼", "TBL-1 › COL-2", "컬럼 둘", "신규", "증거금", ""));
        assertThat(body(read(x, 2), 2)).isEmpty();
    }

    @Test
    void aFilterNamingWhatTheProjectDoesNotHaveIsRefused() {
        long other = projects.createProject("O" + System.nanoTime(), "다른 프로젝트", null);
        long foreignBiz = projects.createBiz(other, "ZZ", "남의 업무").id();

        for (Filter f : List.of(new Filter(foreignBiz, null, null), new Filter(null, 999_999_999L, null), new Filter(null, null, "NEW"))) {
            assertThatThrownBy(() -> matrixExporter.plan(project, new Request(List.of(), Map.of(), f, List.of()))).as(f.toString())
                    .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_FILTER"));
        }
    }
}
