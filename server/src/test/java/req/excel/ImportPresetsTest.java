package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import req.item.ItemDto;
import req.meta.ItemType;

class ImportPresetsTest extends ImportFixture {

    @BeforeEach
    void setUp() {
        setUpProject();
    }

    @Test
    void wingsScreenListByHeaderAliasesSkipsExamples() {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(sheet("화면목록",
                row("팀명", "화면번호", "업무번호", "화면명", "판정"),
                row("예시팀", "AC9999 예시", "0000", "예시 화면", "유지"),
                row("회계팀", "AC0110", "0101", "전표입력", "유지"),
                row("회계팀", "AC0210", 102, "전표조회", "폐기"))));
        ImportRequest r = imports.preset(admin, up, ImportPresets.WINGS_SCREEN_LIST, 0);
        assertThat(r.type()).isEqualTo(ItemType.SCREEN);
        assertThat(r.headerRow()).isEqualTo(1);
        assertThat(r.dataStartRow()).isEqualTo(2);
        assertThat(r.matchOnCode()).isTrue();
        assertThat(r.createMissing()).isTrue();
        assertThat(r.skipIfContains()).isEqualTo("예시");
        assertThat(r.defaults()).isEqualTo(Map.of("origin", "CURRENT"));
        assertThat(r.preset()).isEqualTo(ImportPresets.WINGS_SCREEN_LIST);
        assertThat(r.mapping()).containsExactlyInAnyOrder(map(1, "code"), map(3, "name"), map(2, "fields.job_no"));

        ImportPreview p = imports.preview(admin, up, r);
        assertThat(actions(p)).containsExactly("SKIP", "CREATE", "CREATE");
        assertThat(rowAt(p, 2).note()).contains("예시");
        assertThat(rowAt(p, 3).code()).isEqualTo("AC0110");

        imports.commit(admin, up, r);
        assertThat(list(ItemType.SCREEN)).extracting(ItemDto::code).containsExactly("AC0110", "AC0210");
        ItemDto a = byCode(ItemType.SCREEN, "AC0110");
        assertThat(a.name()).isEqualTo("전표입력");
        assertThat(a.origin()).isEqualTo("CURRENT");
        assertThat(a.fields()).isEqualTo(Map.of("job_no", "0101"));
        assertThat(byCode(ItemType.SCREEN, "AC0210").fields()).isEqualTo(Map.of("job_no", "102"));
        // the 판정 column is never imported
        assertThat(jdbc.sql("select count(*) from item where project_id = ? and (fields::text like '%유지%' or fields::text like '%폐기%')")
                .param(project).query(Long.class).single()).isZero();
    }

    @Test
    void wingsScreenListFindsEveryCodeAliasWhateverTheSpacing() {
        for (String header : List.of("화면ID", "화면id", " 화면번호 ", "화면　아이디")) {
            UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면명", header), row("가", "X")));
            assertThat(imports.preset(admin, up, ImportPresets.WINGS_SCREEN_LIST, 0).mapping()).as(header)
                    .containsExactlyInAnyOrder(map(0, "name"), map(1, "code"));
        }
    }

    @Test
    void wingsScreenInfoLooseCodesAndMarks() {
        long ac0110 = create(ItemType.SCREEN, Map.of("code", "AC0110", "name", "전표입력", "fields.functions", List.of("삭제")));
        long ac0210 = create(ItemType.SCREEN, Map.of("code", "AC0210", "name", "전표조회", "fields.content", "예전 설명"));
        var sheets = new LinkedHashMap<String, List<List<Object>>>();
        sheets.putAll(sheet("화면정의",
                info(Map.of(0, "화면 정의서", 8, "화면 ID", 12, "화면 설명", 14, "기능 구분")),
                info(Map.of(8, "화면 ID", 12, "화면 내용", 13, "주요기능", 14, "조회", 15, "등록", 16, "수정", 17, "삭제", 18, "관리", 19, "출력",
                        20, "기타")),
                info(Map.of(0, 1, 8, " ac 0110 ", 12, "전표를 입력", 13, "저장", 14, "O", 15, "X", 19, "●", 20, "일부", 21, "유지")),
                info(Map.of(0, 2, 8, "ZZ9999", 12, "목록에 없는 화면", 14, "O"))));
        sheets.putAll(sheet("두번째", info(Map.of(8, "AC0210", 12, "두 번째 시트에서", 14, "v"))));
        UUID up = upload(admin, ItemType.SCREEN, xlsx(sheets));

        ImportRequest r = imports.preset(admin, up, ImportPresets.WINGS_SCREEN_INFO, 0);
        assertThat(r.sheet()).isEqualTo(-1);
        assertThat(r.matchOnCode()).isTrue();
        assertThat(r.createMissing()).isFalse();
        assertThat(r.mapping()).containsExactly(map(8, "code"), map(12, "fields.content"), map(13, "fields.main_function"),
                map(14, "fields.functions=조회"), map(15, "fields.functions=등록"), map(16, "fields.functions=수정"),
                map(17, "fields.functions=삭제"), map(18, "fields.functions=관리"), map(19, "fields.functions=출력"),
                map(20, "fields.functions=기타"));

        ImportPreview p = imports.preview(admin, up, r);
        ImportPreview.Row first = p.rows().stream().filter(x -> x.sheet() == 0 && x.rowNum() == 3).findFirst().orElseThrow();
        assertThat(first.action()).isEqualTo("UPDATE");
        assertThat(first.code()).isEqualTo("AC0110");
        assertThat(p.rows().stream().filter(x -> x.sheet() == 1).toList()).singleElement()
                .satisfies(x -> assertThat(x.action()).isEqualTo("UPDATE"));
        // the title, the labels and ZZ9999 are no screens of the list: read past, counted as skipped, not listed
        assertThat(p.rows()).hasSize(2);
        assertThat(p.notListed()).isEqualTo(3);
        assertThat(p.summary()).isEqualTo(new ImportPreview.Summary(0, 2, 3, 0));

        assertThat(imports.commit(admin, up, r).summary()).isEqualTo(new ImportPreview.Summary(0, 2, 3, 0));
        ItemDto a = items.get(ac0110);
        assertThat(a.fields()).containsEntry("content", "전표를 입력").containsEntry("main_function", "저장")
                .containsEntry("functions", List.of("조회", "출력", "기타"));
        assertThat(a.name()).isEqualTo("전표입력");
        ItemDto b = items.get(ac0210);
        assertThat(b.fields()).containsEntry("content", "두 번째 시트에서").containsEntry("functions", List.of("조회"));
        assertThat(list(ItemType.SCREEN)).hasSize(2);
        assertThat(jdbc.sql("select count(*) from item where project_id = ? and fields::text like '%유지%'").param(project)
                .query(Long.class).single()).isZero();
    }

    @Test
    void wingsScreenInfoLettersCanBeMoved() {
        long id = create(ItemType.SCREEN, Map.of("code", "AC0110", "name", "전표입력"));
        long other = create(ItemType.SCREEN, Map.of("code", "AC0210", "name", "전표조회"));
        UUID up = upload(admin, ItemType.SCREEN, xlsx(info(Map.of(8, "무시", 9, "AC0110", 12, "옮긴 열의 화면 ID")),
                info(Map.of(9, "ac 0210 ", 13, "기능"))));
        ImportRequest preset = imports.preset(admin, up, ImportPresets.WINGS_SCREEN_INFO, 0);
        var moved = new ArrayList<ColumnMap>();
        for (ColumnMap m : preset.mapping()) moved.add(m.target().equals("code") ? map(9, "code") : m);
        ImportRequest r = new ImportRequest(preset.sheet(), preset.headerRow(), preset.dataStartRow(), preset.type(), moved, preset.matchOnCode(),
                preset.createMissing(), preset.defaults(), preset.skipIfContains(), preset.preset());
        ImportPreview p = imports.preview(admin, up, r);
        assertThat(actions(p)).containsExactly("UPDATE", "UPDATE");
        imports.commit(admin, up, r);
        assertThat(items.get(id).fields()).containsEntry("content", "옮긴 열의 화면 ID");
        assertThat(items.get(other).fields()).containsEntry("main_function", "기능");
    }

    @Test
    void wingsScreenInfoReadsPastFormSheetsWithoutCountingThemAgainstTheLimit() {
        long ac0110 = create(ItemType.SCREEN, Map.of("code", "AC0110", "name", "전표입력"));
        long ac0210 = create(ItemType.SCREEN, Map.of("code", "AC0210", "name", "전표조회"));
        long ac0310 = create(ItemType.SCREEN, Map.of("code", "AC0310", "name", "전표승인"));
        String sentence = "이 화면은 ".repeat(30); // 150 characters in the code column
        var sheets = new LinkedHashMap<String, List<List<Object>>>();
        int junk = 0;
        String[] codes = {" ac 0110 ", "AC0210", "ac0310"};
        for (int s = 0; s < 3; s++) {
            var rows = new ArrayList<List<Object>>();
            for (int i = 0; i < 17_000; i++) {
                Object cell = switch (i % 6) {
                    case 0 -> "화면\nID"; // a label with a line break
                    case 1 -> "화면\tID";
                    case 2 -> sentence;
                    case 3 -> "화면 ID";
                    case 4 -> 1234;
                    default -> null; // text in another column only, as under a merged title
                };
                rows.add(info(Map.of(0, "화면 정의서 " + (s + 1), 8, cell == null ? "" : cell, 12, "설명 칸")));
                junk++;
                if (i % 1000 == 0) rows.add(row()); // blank rows are no rows at all
            }
            rows.add(info(Map.of(8, codes[s], 12, (s + 1) + "번째 시트의 설명", 14, "O")));
            sheets.putAll(sheet("화면정의 " + (s + 1), rows.toArray(List[]::new)));
        }
        assertThat(junk).isGreaterThan(ImportService.MAX_ROWS);
        UUID up = upload(admin, ItemType.SCREEN, xlsx(sheets));
        ImportRequest r = imports.preset(admin, up, ImportPresets.WINGS_SCREEN_INFO, 0);

        ImportPreview p = imports.preview(admin, up, r);
        assertThat(actions(p)).containsExactly("UPDATE", "UPDATE", "UPDATE");
        assertThat(p.rows()).extracting(ImportPreview.Row::code).containsExactly("AC0110", "AC0210", "AC0310");
        assertThat(p.notListed()).isEqualTo(junk);
        assertThat(p.summary()).isEqualTo(new ImportPreview.Summary(0, 3, junk, 0));

        ImportResult res = imports.commit(admin, up, r);
        assertThat(res.summary()).isEqualTo(new ImportPreview.Summary(0, 3, junk, 0));
        assertThat(res.errors()).isEmpty();
        assertThat(items.get(ac0110).fields()).containsEntry("content", "1번째 시트의 설명").containsEntry("functions", List.of("조회"));
        assertThat(items.get(ac0210).fields()).containsEntry("content", "2번째 시트의 설명");
        assertThat(items.get(ac0310).fields()).containsEntry("content", "3번째 시트의 설명");
    }

    @Test
    void wingsScreenInfoThatAddsMissingScreensCountsEveryRow() {
        // with 목록에 없는 코드는 새로 추가 every row could be one: none is read past; 화면설명 names no screen, so a new one is an error (F38)
        create(ItemType.SCREEN, Map.of("code", "AC0110", "name", "전표입력"));
        UUID up = upload(admin, ItemType.SCREEN, xlsx(info(Map.of(8, "화면\nID")), info(Map.of(8, "AC0110", 12, "설명")),
                info(Map.of(8, "NEW0001", 12, "새 화면"))));
        ImportRequest preset = imports.preset(admin, up, ImportPresets.WINGS_SCREEN_INFO, 0);
        ImportRequest r = new ImportRequest(preset.sheet(), preset.headerRow(), preset.dataStartRow(), preset.type(), preset.mapping(),
                preset.matchOnCode(), true, preset.defaults(), preset.skipIfContains(), preset.preset());
        ImportPreview p = imports.preview(admin, up, r);
        assertThat(p.notListed()).isZero();
        assertThat(actions(p)).containsExactly("ERROR", "UPDATE", "ERROR");
        assertThat(p.rows().get(0).errors()).extracting(ImportPreview.Error::code).containsExactly("INVALID_CODE");
        assertThat(p.rows().get(2).errors()).extracting(ImportPreview.Error::code).containsExactly(ImportPlanner.NAME_REQUIRED);
    }

    /** One sheet row from column index to value. */
    private static List<Object> info(Map<Integer, Object> cells) {
        int width = cells.keySet().stream().mapToInt(Integer::intValue).max().orElse(-1) + 1;
        var row = new ArrayList<Object>();
        for (int c = 0; c < width; c++) row.add(cells.get(c));
        return row;
    }
}
