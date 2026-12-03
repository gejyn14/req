package req.excel;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.dhatim.fastexcel.reader.CellType;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import req.meta.ItemType;
import req.meta.LinkType;

class XlsxExporterTest extends ExportFixture {

    @BeforeEach
    void setUp() {
        setUpProject();
    }

    @Test
    void headerLabelsSheetNameFrozenRowAndWidths() {
        long s = item(ItemType.SCREEN, Map.of("name", "계좌조회"));
        byte[] x = export(new ExportSpec(project, ItemType.SCREEN, List.of(s), List.of("code", "name", "fields.screen_type", "originLabel"),
                Map.of("code", 140, "name", 70)));
        assertThat(sheetName(x)).isEqualTo("화면");
        assertThat(texts(read(x).get(0))).containsExactly("화면ID", "화면명", "화면유형", "구분");
        String sheet = part(x, "xl/worksheets/sheet1.xml");
        assertThat(sheet).contains("ySplit=\"1\"").contains("state=\"frozen\"");
        assertThat(sheet).contains("width=\"20.0\"").contains("width=\"10.0\""); // pixels / 7
        // row 1 is bold: its cells carry a style that is not the default one
        assertThat(sheet).containsPattern("<c r=\"A1\" s=\"[1-9]\\d*\"");
    }

    @Test
    void aNarrowedListSaysItsConditionsInTheFileNameAndOnRowOne_theHeaderAndRowsBelow() {
        long a = item(ItemType.SCREEN, Map.of("name", "가"));
        long b = item(ItemType.SCREEN, Map.of("name", "나"));
        ExportSpec spec = new ExportSpec(project, ItemType.SCREEN, List.of(a, b), List.of("rowNum", "code", "name"), Map.of(), null, null,
                List.of("업무 현황 가", "상태 작성중", " "));
        XlsxExporter.Plan plan = exporter.plan(spec);
        assertThat(plan.fileName()).contains("_화면_업무 현황 가 상태 작성중_").endsWith(".xlsx");
        var rows = read(export(spec));
        assertThat(rows.get(0).get(0).getText()).startsWith("화면 · 업무 현황 가 · 상태 작성중 · ").endsWith(" 기준");
        assertThat(texts(rows.get(1))).containsExactly("#", "화면ID", "화면명");
        assertThat(texts(rows.get(2)).get(0)).as("the row number counts the rows, not the sheet's").isEqualTo("1");
        assertThat(texts(rows.get(3)).get(2)).isEqualTo("나");
        assertThat(part(export(spec), "xl/worksheets/sheet1.xml")).contains("ySplit=\"2\"");

        XlsxExporter.Plan whole = exporter.plan(new ExportSpec(project, ItemType.SCREEN, List.of(a), List.of("code"), Map.of()));
        assertThat(whole.title()).isNull();
        assertThat(whole.fileName()).doesNotContain("업무");
    }

    @Test
    void valuesByFieldTypeAndRowsFollowItemIdsOrder() {
        long a = item(ItemType.SCREEN, Map.of("name", "가", "fields.screen_type", "조회", "fields.functions", List.of("조회", "출력")));
        long b = item(ItemType.SCREEN, Map.of("name", "나", "origin", "NEW"));
        long p1 = item(ItemType.PROGRAM, Map.of("code", "P1"));
        long p2 = item(ItemType.PROGRAM, Map.of("code", "P2"));
        link(LinkType.USES, a, p1);
        link(LinkType.USES, a, p2);
        long ba = item(ItemType.BA_REQ, Map.of("code", "R1"));
        link(LinkType.REQ_ITEM, ba, a);
        byte[] x = export(ItemType.SCREEN, List.of(b, a), "rowNum", "name", "fields.functions", "link:USES:out", "originLabel", "link:REQ_ITEM:in");
        var rows = read(x);
        assertThat(rows).hasSize(3);
        assertThat(texts(rows.get(1))).containsExactly("1", "나", "", "", "신규", "");
        assertThat(texts(rows.get(2))).containsExactly("2", "가", "조회, 출력", "P1, P2", "변경", "R1");
        assertThat(rows.get(1).get(0).getType()).isEqualTo(CellType.NUMBER);
    }

    @Test
    void numberDateBooleanAndUserAndRefCells() {
        long s = item(ItemType.SCREEN, Map.of("name", "화면"));
        long io = item(ItemType.SCREEN_IO, s, Map.of("code", "ACCT", "fields.length", 12, "fields.mandatory", true));
        long io2 = item(ItemType.SCREEN_IO, s, Map.of("code", "B", "fields.length", 3.5, "fields.mandatory", false));
        byte[] x = export(ItemType.SCREEN_IO, List.of(io, io2), "parent", "code", "fields.length", "fields.mandatory", "owner");
        var rows = read(x);
        String parentCode = jdbc.sql("select code from item where id = ?").param(s).query(String.class).single();
        assertThat(texts(rows.get(0))).containsExactly("화면ID", "항목ID", "길이", "필수", "담당자");
        assertThat(rows.get(1).get(0).getText()).isEqualTo(parentCode);
        assertThat(rows.get(1).get(2).getType()).isEqualTo(CellType.NUMBER);
        assertThat(rows.get(1).get(2).asNumber()).isEqualByComparingTo("12");
        assertThat(rows.get(2).get(2).asNumber()).isEqualByComparingTo("3.5");
        assertThat(rows.get(1).get(3).getText()).isEqualTo("Y");
        assertThat(texts(rows.get(2)).get(3)).isEmpty();
    }

    @Test
    void datesAreDateCellsFormattedYyyyMmDd() {
        long t = item(ItemType.UNIT_TEST, Map.of("name", "케이스", "fields.tested_on", "2026-11-24"));
        byte[] x = export(ItemType.UNIT_TEST, List.of(t), "name", "fields.tested_on");
        var cell = read(x).get(1).get(1);
        assertThat(cell.getType()).isEqualTo(CellType.NUMBER);
        assertThat(part(x, "xl/styles.xml")).contains("formatCode=\"yyyy-mm-dd\"");
        assertThat(part(x, "xl/worksheets/sheet1.xml")).containsPattern("<c r=\"B2\" s=\"[1-9]\\d*\" t=\"n\"><v>46350");
        assertThat(cell.asDate().toLocalDate()).isEqualTo(LocalDate.of(2026, 11, 24));
    }

    @Test
    void userAndItemRefFieldsShowNamesAndCodes() {
        long prog = item(ItemType.PROGRAM, Map.of("code", "PGM-X"));
        String refKey = "ref" + System.nanoTime();
        jdbc.sql("""
                insert into template_field (template_id, biz_id, key, label, field_type, options, required, sort_key)
                select t.id, null, ?, '참조', 'ITEM_REF', '{"refType":"PROGRAM"}'::jsonb, false, 'zz1' from template t
                where t.project_id = ? and t.item_type = 'SCREEN'""").param(refKey).param(project).update();
        jdbc.sql("""
                insert into template_field (template_id, biz_id, key, label, field_type, options, required, sort_key)
                select t.id, null, ?, '검토자', 'USER', '{}'::jsonb, false, 'zz2' from template t
                where t.project_id = ? and t.item_type = 'SCREEN'""").param(refKey + "u").param(project).update();
        long s = item(ItemType.SCREEN, Map.of("name", "화면", "fields." + refKey, prog, "fields." + refKey + "u", admin.id(), "owner", admin.id()));
        byte[] x = export(ItemType.SCREEN, List.of(s), "fields." + refKey, "fields." + refKey + "u", "owner");
        assertThat(texts(read(x).get(1))).containsExactly("PGM-X", admin.displayName(), admin.displayName());
        assertThat(texts(read(x).get(0))).containsExactly("참조", "검토자", "담당자");
    }

    @Test
    void textStartingWithEqualsIsTheLiteralTextNotAFormula() {
        long s = item(ItemType.SCREEN, Map.of("name", "=1+1", "fields.job_no", "=HYPERLINK(\"http://x\")", "fields.menu_path", "+SUM(A1)"));
        byte[] x = export(ItemType.SCREEN, List.of(s), "name", "fields.job_no", "fields.menu_path");
        var row = read(x).get(1);
        for (int i = 0; i < 3; i++) assertThat(row.get(i).getType()).isEqualTo(CellType.STRING);
        assertThat(texts(row)).containsExactly("=1+1", "=HYPERLINK(\"http://x\")", "+SUM(A1)");
        assertThat(row.get(0).getFormula()).isNull();
        assertThat(part(x, "xl/worksheets/sheet1.xml")).doesNotContain("<f>");
    }

    @Test
    void controlCharactersAndHugeTextDoNotBreakTheFile() {
        long s = item(ItemType.SCREEN, Map.of("name", "a\u0001b\tc"));
        jdbc.sql("update item set fields = jsonb_set(fields, '{content}', to_jsonb(repeat('가', 40000))) where id = ?").param(s).update();
        byte[] x = export(ItemType.SCREEN, List.of(s), "name", "fields.content");
        var row = read(x).get(1);
        assertThat(row.get(0).getText()).isEqualTo("ab\tc");
        assertThat(row.get(1).getText()).hasSize(32_767);
    }

    @Test
    void skipsIdsThatAreNotLiveItemsOfTheProjectAndType() {
        long a = item(ItemType.SCREEN, Map.of("name", "하나"));
        long gone = item(ItemType.SCREEN, Map.of("name", "삭제"));
        delete(gone);
        long prog = item(ItemType.PROGRAM, Map.of("name", "다른 종류"));
        long b = item(ItemType.SCREEN, Map.of("name", "둘"));
        long other = projects.createProject("O" + System.nanoTime(), "다른 프로젝트", null);
        long foreign = jdbc.sql("""
                insert into item (project_id, item_type, code, sort_key, created_by, updated_by)
                values (?, 'SCREEN', 'F1', 'a', ?, ?) returning id""").param(other).param(admin.id()).param(admin.id()).query(Long.class).single();
        List<Long> ids = new ArrayList<>(List.of(0L, -5L, a, gone, prog, foreign, 999_999_999L, b, a));
        var rows = read(export(ItemType.SCREEN, ids, "rowNum", "name"));
        assertThat(rows.stream().skip(1).map(r -> texts(r)).toList()).containsExactly(List.of("1", "하나"), List.of("2", "둘"));
    }

    @Test
    void commentsAndAttachmentsAreOpenThreadCountsAndFileNames() {
        long s = item(ItemType.SCREEN, Map.of("name", "화면"));
        long quiet = item(ItemType.SCREEN, Map.of("name", "조용"));
        for (int i = 0; i < 2; i++) thread(s, null, false);
        thread(s, "name", false);
        thread(s, null, true); // resolved: not counted
        jdbc.sql("insert into comment_thread (project_id, item_id, field, created_by) values (?, ?, null, ?)")
                .param(project).param(s).param(admin.id()).update(); // no comment in it: not counted
        jdbc.sql("insert into blob_file (sha256, size) values ('h" + s + "', 1) on conflict do nothing").update();
        for (String f : List.of("설계서.pdf", "화면.png")) file(s, f, false);
        file(s, "지운 파일.txt", true);
        var rows = read(export(ItemType.SCREEN, List.of(s, quiet), "name", "count:comments", "count:attachments"));
        assertThat(rows.get(1).get(1).getType()).isEqualTo(CellType.NUMBER);
        assertThat(rows.get(1).get(1).asNumber()).isEqualByComparingTo("3");
        assertThat(rows.get(1).get(2).getText()).isEqualTo("설계서.pdf, 화면.png");
        assertThat(texts(rows.get(2))).containsExactly("조용", "", "");
    }

    @Test
    void impactIsTheCodesOfTheItemsWhoseChangeFlaggedIt() {
        long s = item(ItemType.SCREEN, Map.of("name", "화면"));
        long quiet = item(ItemType.SCREEN, Map.of("name", "조용"));
        for (String code : List.of("PGM-B", "PGM-A")) {
            long source = item(ItemType.PROGRAM, Map.of("code", code));
            jdbc.sql("insert into impact_flag (item_id, source_id, project_id, item_type, actor_id, at) values (?, ?, ?, 'SCREEN', ?, now())")
                    .param(s).param(source).param(project).param(admin.id()).update();
        }
        var rows = read(export(ItemType.SCREEN, List.of(s, quiet), "name", "count:impact"));
        assertThat(texts(rows.get(0))).containsExactly("화면명", "영향");
        assertThat(rows.get(1).get(1).getText()).isEqualTo("PGM-A, PGM-B");
        assertThat(texts(rows.get(2))).containsExactly("조용", "");
    }

    @Test
    void sheetNameAndFileNamesAreSanitized() {
        assertThat(XlsxExporter.sheetName("a[b]c:d*e?f/g\\h")).isEqualTo("abcdefgh");
        assertThat(XlsxExporter.sheetName("x".repeat(40))).hasSize(31);
        assertThat(XlsxExporter.sheetName("[]")).isEqualTo("Sheet1");
        assertThat(XlsxExporter.fileSafe("a\\b/c:d*e?f\"g<h>i|j")).isEqualTo("abcdefghij");
        assertThat(XlsxExporter.fileSafe("///")).isEqualTo("export");
    }

    @Test
    void twentyThousandRowsStreamInReasonableTime() {
        int n = 20_000;
        long bizId = jdbc.sql("select id from biz where project_id = ? order by id limit 1").param(project).query(Long.class).optional().orElseGet(() ->
                jdbc.sql("insert into biz (project_id, code, name, sort_key) values (?, 'B1', '증거금', '00000001') returning id")
                        .param(project).query(Long.class).single());
        jdbc.sql("""
                insert into item (project_id, item_type, code, name, biz_id, owner_ids, status, sort_key, fields, created_by, updated_by)
                select ?, 'SCREEN', 'S' || g, '화면 ' || g, ?, array[?::bigint], '작성중', lpad(g::text, 8, '0'),
                  jsonb_build_object('screen_type', '조회', 'menu_path', '메뉴/' || g, 'job_no', 'J' || g, 'content', repeat('내용 ', 20),
                    'main_function', '기능 ' || g, 'functions', jsonb_build_array('조회', '출력')), ?, ?
                from generate_series(1, ?) g""").param(project).param(bizId).param(admin.id()).param(admin.id()).param(admin.id()).param(n).update();
        jdbc.sql("""
                insert into item (project_id, item_type, code, sort_key, created_by, updated_by)
                select ?, 'PROGRAM', 'P' || g, lpad(g::text, 8, '0'), ?, ? from generate_series(1, 2000) g""")
                .param(project).param(admin.id()).param(admin.id()).update();
        jdbc.sql("""
                insert into link (project_id, link_type, from_id, to_id, attrs, created_by)
                select ?, 'USES', s.id, p.id, '{}'::jsonb, ?
                from (select id, row_number() over (order by id) r from item where project_id = ? and item_type = 'SCREEN') s
                join (select id, row_number() over (order by id) r from item where project_id = ? and item_type = 'PROGRAM') p on p.r = s.r % 2000 + 1""")
                .param(project).param(admin.id()).param(project).param(project).update();
        List<Long> ids = jdbc.sql("select id from item where project_id = ? and item_type = 'SCREEN' order by sort_key").param(project)
                .query(Long.class).list();
        assertThat(ids).hasSize(n);
        List<String> cols = List.of("rowNum", "code", "name", "biz", "system", "originLabel", "owner", "status", "fields.screen_type", "fields.menu_path",
                "fields.job_no", "fields.content", "fields.main_function", "fields.functions", "link:USES:out", "link:REQ_ITEM:in", "link:TESTS:out",
                "count:attachments", "count:comments");
        long t0 = System.nanoTime();
        byte[] x = export(ItemType.SCREEN, ids, cols.toArray(String[]::new));
        long ms = (System.nanoTime() - t0) / 1_000_000;
        System.out.println("EXPORT-20K rows=" + n + " cols=" + cols.size() + " ms=" + ms + " bytes=" + x.length);
        assertThat(ms).isLessThan(10_000);
        var rows = read(x);
        assertThat(rows).hasSize(n + 1);
        assertThat(texts(rows.get(n))).startsWith(String.valueOf(n), "S" + n, "화면 " + n);
        assertThat(rows.get(1).get(14).getText()).startsWith("P");
    }

    private void thread(long item, String field, boolean resolved) {
        long t = jdbc.sql("insert into comment_thread (project_id, item_id, field, created_by, resolved_at) values (?, ?, ?, ?, ?) returning id")
                .param(project).param(item).param(field).param(admin.id()).param(resolved ? java.time.OffsetDateTime.now() : null)
                .query(Long.class).single();
        jdbc.sql("insert into comment (thread_id, author_id, body) values (?, ?, '내용')").param(t).param(admin.id()).update();
    }

    private void file(long item, String name, boolean removed) {
        jdbc.sql("""
                insert into attachment (project_id, item_id, sha256, file_name, content_type, size, uploaded_by, removed_at)
                values (?, ?, ?, ?, 'application/octet-stream', 1, ?, ?)""")
                .param(project).param(item).param("h" + item).param(name).param(admin.id()).param(removed ? java.time.OffsetDateTime.now() : null).update();
    }
}
