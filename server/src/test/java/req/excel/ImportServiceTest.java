package req.excel;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import req.auth.Role;
import req.auth.UserPrincipal;
import req.common.ApiException;
import req.item.ItemDto;
import req.item.ItemsChangedEvent;
import req.meta.ItemType;
import req.support.TempStorage;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

@RecordApplicationEvents
class ImportServiceTest extends ImportFixture {

    private static final Duration WAIT = Duration.ofSeconds(10);

    @Autowired ApplicationEvents events;
    private final List<TestWs> sockets = new ArrayList<>();

    @BeforeEach
    void setUp() {
        setUpProject();
    }

    @AfterEach
    void closeSockets() {
        sockets.forEach(TestWs::close);
    }

    private static final ColumnMap[] CODE_NAME = {map(0, "code"), map(1, "name")};

    @Test
    void createThenUpdateByCode() {
        UUID first = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명"), row("AC0110", "전표입력")));
        ImportRequest r = req(ItemType.SCREEN, CODE_NAME);
        ImportPreview p = imports.preview(admin, first, r);
        assertThat(actions(p)).containsExactly("CREATE");
        ImportPreview.Row created = rowAt(p, 2);
        assertThat(created.code()).isEqualTo("AC0110");
        assertThat(created.changes()).containsEntry("name", java.util.Arrays.asList(null, "전표입력"));
        assertThat(p.summary()).isEqualTo(new ImportPreview.Summary(1, 0, 0, 0));

        ImportResult res = imports.commit(admin, first, r);
        assertThat(res.summary()).isEqualTo(new ImportPreview.Summary(1, 0, 0, 0));
        assertThat(res.batchId()).isNotNull();
        ItemDto item = byCode(ItemType.SCREEN, "AC0110");
        assertThat(item.name()).isEqualTo("전표입력");
        assertThat(item.origin()).isEqualTo("CURRENT");

        UUID second = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명"), row("AC0110", "전표 입력")));
        ImportPreview p2 = imports.preview(admin, second, r);
        assertThat(actions(p2)).containsExactly("UPDATE");
        assertThat(rowAt(p2, 2).changes()).containsExactly(Map.entry("name", List.of("전표입력", "전표 입력")));

        ImportResult res2 = imports.commit(admin, second, r);
        assertThat(res2.summary()).isEqualTo(new ImportPreview.Summary(0, 1, 0, 0));
        assertThat(list(ItemType.SCREEN)).extracting(ItemDto::code).containsExactly("AC0110");
        assertThat(byCode(ItemType.SCREEN, "AC0110").name()).isEqualTo("전표 입력");
        List<String> fields = jdbc.sql("select coalesce(field, op) from item_history where item_id = ? and batch_id = ? order by id")
                .param(item.id()).param(res2.batchId()).query(String.class).list();
        assertThat(fields).containsExactly("name");
    }

    @Test
    void blankCellDoesNotClear() {
        long id = create(ItemType.SCREEN, Map.of("code", "AC0110", "name", "전표입력", "fields.menu_path", "회계>전표"));
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "메뉴 경로"), row("AC0110", "전표 입력", "   ")));
        ImportRequest r = req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, "fields.menu_path"));
        ImportPreview p = imports.preview(admin, up, r);
        assertThat(rowAt(p, 2).action()).isEqualTo("UPDATE");
        assertThat(rowAt(p, 2).changes()).containsOnlyKeys("name");

        imports.commit(admin, up, r);
        ItemDto after = items.get(id);
        assertThat(after.name()).isEqualTo("전표 입력");
        assertThat(after.fields()).containsEntry("menu_path", "회계>전표");
    }

    @Test
    void invalidSelectRowIsErrorOthersCommit() {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "화면유형"), row("S1", "가", "조회"), row("S2", "나", "검색"),
                row("S3", "다", "등록")));
        ImportRequest r = req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, "fields.screen_type"));
        ImportPreview p = imports.preview(admin, up, r);
        assertThat(actions(p)).containsExactly("CREATE", "ERROR", "CREATE");
        ImportPreview.Row bad = rowAt(p, 3);
        assertThat(bad.errors()).singleElement().satisfies(e -> {
            assertThat(e.target()).isEqualTo("fields.screen_type");
            assertThat(e.code()).isEqualTo("INVALID_CHOICE");
            assertThat(e.message()).contains("검색");
        });

        ImportResult res = imports.commit(admin, up, r);
        assertThat(res.summary()).isEqualTo(new ImportPreview.Summary(2, 0, 0, 1));
        assertThat(res.errors()).extracting(ImportPreview.Row::rowNum).containsExactly(3);
        assertThat(list(ItemType.SCREEN)).extracting(ItemDto::code).containsExactly("S1", "S3");
        assertThat(byCode(ItemType.SCREEN, "S3").fields()).containsEntry("screen_type", "등록");
    }

    @Test
    void childRowsResolveParent() {
        long ac0110 = create(ItemType.SCREEN, Map.of("code", "AC0110", "name", "전표입력"));
        long ac0210 = create(ItemType.SCREEN, Map.of("code", "AC0210", "name", "전표조회"));
        UUID up = upload(admin, ItemType.SCREEN_IO, xlsx(row("화면ID", "항목ID", "항목명", "입출력"), row("AC0110", "ACCT", "계좌번호", "입력"),
                row("NOPE", "X1", "엑스", "입력"), row("AC0210", "ACCT", "계좌번호", "출력")));
        ImportRequest r = req(ItemType.SCREEN_IO, map(0, "parent"), map(1, "code"), map(2, "name"), map(3, "fields.io"));
        ImportPreview p = imports.preview(admin, up, r);
        assertThat(actions(p)).containsExactly("CREATE", "ERROR", "CREATE");
        assertThat(rowAt(p, 3).errors()).singleElement().satisfies(e -> {
            assertThat(e.code()).isEqualTo("UNKNOWN_PARENT");
            assertThat(e.target()).isEqualTo("parent");
        });

        imports.commit(admin, up, r);
        assertThat(items.list(project, ItemType.SCREEN_IO, ac0110)).singleElement().satisfies(c -> {
            assertThat(c.code()).isEqualTo("ACCT");
            assertThat(c.fields()).containsEntry("io", "입력");
        });
        assertThat(items.list(project, ItemType.SCREEN_IO, ac0210)).singleElement()
                .satisfies(c -> assertThat(c.fields()).containsEntry("io", "출력"));

        // the same file again: matched by parent and code, so nothing new
        UUID again = upload(admin, ItemType.SCREEN_IO, xlsx(row("화면ID", "항목ID", "항목명", "입출력"), row("AC0110", "ACCT", "계좌번호", "입출력"),
                row("AC0210", "ACCT", "계좌번호", "출력")));
        ImportPreview p2 = imports.preview(admin, again, r);
        assertThat(actions(p2)).containsExactly("UPDATE", "SKIP");
        assertThat(rowAt(p2, 2).changes()).containsExactly(Map.entry("fields.io", List.of("입력", "입출력")));
        assertThat(rowAt(p2, 3).note()).isEqualTo("변경 없음");
    }

    @Test
    void previewWritesNothing() {
        long id = create(ItemType.SCREEN, Map.of("code", "AC0110", "name", "전표입력"));
        long itemsBefore = itemCount();
        long historyBefore = historyCount();
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명"), row("AC0110", "바뀐 이름"), row("NEW1", "새 화면")));
        ImportPreview p = imports.preview(admin, up, req(ItemType.SCREEN, CODE_NAME));
        assertThat(actions(p)).containsExactly("UPDATE", "CREATE");
        imports.preview(admin, up, req(ItemType.SCREEN, CODE_NAME));
        assertThat(itemCount()).isEqualTo(itemsBefore);
        assertThat(historyCount()).isEqualTo(historyBefore);
        assertThat(items.get(id).name()).isEqualTo("전표입력");
        assertThat(events.stream(ItemsChangedEvent.class).filter(e -> e.projectId() == project).count()).isEqualTo(1); // the create above
    }

    @Test
    void commitIsOneTransaction() {
        var rows = new ArrayList<List<Object>>();
        rows.add(row("화면ID", "화면명"));
        for (int i = 1; i <= 10; i++) rows.add(row(String.format("R%02d", i), "화면 " + i));
        UUID up = upload(admin, ItemType.SCREEN, xlsx(sheet("화면", rows.toArray(List[]::new))));
        ImportRequest r = req(ItemType.SCREEN, CODE_NAME);
        // a failure inside the batch after five rows were written: the sixth insert raises
        jdbc.sql("""
                create or replace function import_test_fail() returns trigger language plpgsql as $$
                begin
                  if new.project_id = %d and new.code = 'R06' then raise exception 'injected failure'; end if;
                  return new;
                end $$""".formatted(project)).update();
        jdbc.sql("create trigger import_test_fail before insert on item for each row execute function import_test_fail()").update();
        try {
            assertThatThrownBy(() -> imports.commit(admin, up, r)).hasMessageContaining("injected failure");
            assertThat(itemCount()).isZero();
            assertThat(historyCount()).isZero();
        } finally {
            jdbc.sql("drop trigger if exists import_test_fail on item").update();
            jdbc.sql("drop function if exists import_test_fail()").update();
        }
        // the upload is still there, and the same commit now goes through whole
        assertThat(imports.commit(admin, up, r).summary().create()).isEqualTo(10);
        assertThat(itemCount()).isEqualTo(10);
    }

    @Test
    void mappingSavedAndSuggestedByHeaderSignature() {
        ImportRequest mine = new ImportRequest(0, 1, 2, ItemType.SCREEN, List.of(map(0, "code"), map(1, "name"), map(2, "fields.menu_path")),
                true, false, Map.of("origin", "NEW"), "샘플", null);
        UUID first = upload(admin, ItemType.SCREEN, xlsx(row(" 화면ID ", "화면  이름", "메뉴"), row("A", "가", "회계")));
        imports.saveMapping(admin, first, "회계팀 목록", mine);
        imports.saveMapping(admin, first, "회계팀 목록", mine); // an upsert: still one
        assertThat(jdbc.sql("select count(*) from import_mapping where project_id = ? and name = '회계팀 목록'").param(project)
                .query(Long.class).single()).isEqualTo(1);
        assertThat(imports.mappings(project, ItemType.SCREEN)).singleElement().satisfies(m -> {
            assertThat(m.name()).isEqualTo("회계팀 목록");
            assertThat(m.request()).isEqualTo(mine);
        });

        // the same headers, spaced differently, and trailing empty columns: the saved mapping is suggested
        ImportUpload same = imports.upload(admin, project, ItemType.SCREEN, file(xlsx(row("화면ID", "화면 이름", "메뉴　", null, ""),
                row("B", "나", "자금"))));
        assertThat(same.suggestedName()).isEqualTo("회계팀 목록");
        assertThat(same.suggested()).isEqualTo(mine);

        // other headers: no saved mapping; the template and core labels are matched instead
        ImportUpload other = imports.upload(admin, project, ItemType.SCREEN, file(xlsx(row("화면ID", "화면명", "업무", "담당자", "상태", "화면유형",
                "무관한 열"), row("C", "다", null, null, null, "조회", "x"))));
        assertThat(other.suggestedName()).isNull();
        assertThat(other.suggested().mapping()).containsExactly(map(0, "code"), map(1, "name"), map(2, "biz"), map(3, "owner"), map(4, "status"),
                map(5, "fields.screen_type"));
        assertThat(other.suggested().headerRow()).isEqualTo(1);
        assertThat(other.suggested().dataStartRow()).isEqualTo(2);
        assertThat(other.suggested().matchOnCode()).isTrue();

        // a list exported under conditions: they are on row 1, the header on row 2 (XlsxExporter), and the rows follow it
        ImportUpload narrowed = imports.upload(admin, project, ItemType.SCREEN, file(xlsx(row("화면 · 업무 현황 가 · 2031-06-01 10:00 기준"),
                row("화면ID", "화면명", "화면유형"), row("E", "마", "조회"))));
        assertThat(narrowed.suggested().mapping()).containsExactly(map(0, "code"), map(1, "name"), map(2, "fields.screen_type"));
        assertThat(narrowed.suggested().headerRow()).isEqualTo(2);
        assertThat(narrowed.suggested().dataStartRow()).isEqualTo(3);

        // a mapping of another type is not suggested for this one
        ImportUpload program = imports.upload(admin, project, ItemType.PROGRAM, file(xlsx(row(" 화면ID ", "화면  이름", "메뉴"), row("D", "라", "x"))));
        assertThat(program.suggestedName()).isNull();
        assertThat(imports.mappings(project, ItemType.PROGRAM)).isEmpty();
    }

    @Test
    void uploadDescribesSheetsWithASampleOfTwentyRows() {
        var rows = new ArrayList<List<Object>>();
        rows.add(row("화면ID", "화면명", null, "비고"));
        for (int i = 1; i <= 30; i++) rows.add(row("S" + i, "화면 " + i, null, i % 2 == 0 ? 2.0 * i : null));
        var sheets = new java.util.LinkedHashMap<String, List<List<Object>>>();
        sheets.putAll(sheet("목록", rows.toArray(List[]::new)));
        sheets.putAll(sheet("빈 시트"));
        ImportUpload up = imports.upload(admin, project, ItemType.SCREEN, file(xlsx(sheets)));
        assertThat(up.sheets()).hasSize(2);
        ImportUpload.Sheet s = up.sheets().get(0);
        assertThat(s.index()).isZero();
        assertThat(s.name()).isEqualTo("목록");
        assertThat(s.rowCount()).isEqualTo(31);
        assertThat(s.colCount()).isEqualTo(4);
        assertThat(s.sample()).hasSize(20);
        assertThat(s.sample().get(0)).containsExactly("화면ID", "화면명", "", "비고");
        assertThat(s.sample().get(2)).containsExactly("S2", "화면 2", "", "4");
        assertThat(up.sheets().get(1).rowCount()).isZero();
        Path stored = TempStorage.dir().resolve("imports").resolve(up.importId() + ".xlsx");
        assertThat(stored).exists();
    }

    @Test
    void notAnXlsxIsRefused() {
        assertThatThrownBy(() -> imports.upload(admin, project, ItemType.SCREEN, file("화면ID,화면명\n".getBytes())))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.status()).isEqualTo(HttpStatus.BAD_REQUEST);
                    assertThat(e.code()).isEqualTo("INVALID_FILE");
                });
        byte[] ole2 = {(byte) 0xD0, (byte) 0xCF, 0x11, (byte) 0xE0, (byte) 0xA1, (byte) 0xB1, 0x1A, (byte) 0xE1, 0, 0};
        assertThatThrownBy(() -> imports.upload(admin, project, ItemType.SCREEN, file(ole2)))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.getMessage()).contains("xlsx"));
    }

    @Test
    void rowsTheImporterMayNotChangeAreForbiddenTheRestCommit() {
        biz("AC");
        long acScreen = create(ItemType.SCREEN, Map.of("code", "AC0110", "name", "회계 화면", "biz", "AC"));
        UserPrincipal ba = member(Role.BA, "MG");
        UUID up = upload(ba, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "업무"), row("MG0110", "증거금 화면", "MG"), row("AC0210", "회계 새 화면", "AC"),
                row("AC0110", "회계 화면 바꿈", null)));
        ImportRequest r = req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, "biz"));
        ImportPreview p = imports.preview(ba, up, r);
        assertThat(actions(p)).containsExactly("CREATE", "ERROR", "ERROR");
        assertThat(rowAt(p, 3).errors()).extracting(ImportPreview.Error::code).containsExactly("FORBIDDEN");
        assertThat(rowAt(p, 4).errors()).extracting(ImportPreview.Error::code).containsExactly("FORBIDDEN");

        ImportResult res = imports.commit(ba, up, r);
        assertThat(res.summary()).isEqualTo(new ImportPreview.Summary(1, 0, 0, 2));
        assertThat(byCode(ItemType.SCREEN, "MG0110").bizId()).isEqualTo(biz("MG"));
        assertThat(byCode(ItemType.SCREEN, "AC0210")).isNull();
        assertThat(items.get(acScreen).name()).isEqualTo("회계 화면");
    }

    @Test
    void aBaImportTriagesAnothersBizReqButLeavesItsText() {
        UserPrincipal ba = member(Role.BA, "MG");
        long theirs = create(ItemType.BIZ_REQ, Map.of("code", "H1", "name", "현업이 쓴 그대로", "biz", "MG"));
        long other = create(ItemType.BIZ_REQ, Map.of("code", "H2", "name", "둘째", "biz", "MG"));
        UUID up = upload(ba, ItemType.BIZ_REQ, xlsx(row("요구사항ID", "요구사항명", "담당자"), row("H1", "BA 가 고침", ba.login()),
                row("H2", null, ba.login())));
        ImportRequest r = req(ItemType.BIZ_REQ, map(0, "code"), map(1, "name"), map(2, "owner"));
        ImportPreview p = imports.preview(ba, up, r);
        assertThat(actions(p)).containsExactly("ERROR", "UPDATE");
        assertThat(rowAt(p, 2).errors()).extracting(ImportPreview.Error::target, ImportPreview.Error::code)
                .containsExactly(tuple("name", "FORBIDDEN"));

        imports.commit(ba, up, r);
        assertThat(items.get(theirs).name()).isEqualTo("현업이 쓴 그대로");
        assertThat(items.get(theirs).ownerId()).isNull();
        assertThat(items.get(other).ownerId()).isEqualTo(ba.id());
    }

    /**
     * P1: an import changes no workflow status. A row that would is ERROR and writes nothing; an unchanged status is no
     * change; a new requirement is created at 작성중 with the status cell refused.
     */
    @Test
    void anImportLeavesWorkflowStatusesToTheFlow() {
        UserPrincipal ba = member(Role.BA, "MG");
        long mine = create(ItemType.BA_REQ, Map.of("code", "B1", "name", "BA 요구사항", "biz", "MG", "owner", ba.id()));
        long same = create(ItemType.BA_REQ, Map.of("code", "B2", "name", "그대로", "biz", "MG", "owner", ba.id()));
        UUID up = upload(ba, ItemType.BA_REQ, xlsx(row("요구사항ID", "요구사항명", "상태"), row("B1", "이름도 바꿈", "확인완료"),
                row("B2", null, "작성중"), row("B3", "새 요구사항", "확인완료")));
        ImportRequest r = req(ItemType.BA_REQ, map(0, "code"), map(1, "name"), map(2, "status"));
        ImportPreview p = imports.preview(ba, up, r);
        assertThat(actions(p)).containsExactly("ERROR", "SKIP", "CREATE");
        assertThat(rowAt(p, 2).errors()).extracting(ImportPreview.Error::target, ImportPreview.Error::code)
                .containsExactly(tuple("status", "STATUS_READ_ONLY"));
        assertThat(rowAt(p, 4).errors()).extracting(ImportPreview.Error::target, ImportPreview.Error::code)
                .containsExactly(tuple("status", "STATUS_READ_ONLY"));

        imports.commit(ba, up, r);
        assertThat(items.get(mine).name()).isEqualTo("BA 요구사항");
        assertThat(items.get(mine).status()).isEqualTo("작성중");
        assertThat(items.get(same).status()).isEqualTo("작성중");
        assertThat(byCode(ItemType.BA_REQ, "B3").status()).isEqualTo("작성중");
    }

    @Test
    void anUploadBelongsToItsUploader() {
        TestSession owner = user(Role.BA, "MG");
        TestSession other = user(Role.BA, "MG");
        long p = jdbc.sql("select min(id) from project").query(Long.class).single();
        TestResponse up = owner.upload("/api/projects/" + p + "/imports?type=SCREEN", "file", "목록.xlsx",
                xlsx(row("화면ID", "화면명"), row("OWN" + UUID.randomUUID().toString().substring(0, 6), "가")));
        assertThat(up.status()).isEqualTo(200);
        String id = up.json().path("importId").asString();
        Map<String, Object> body = Map.of("sheet", 0, "headerRow", 1, "dataStartRow", 2, "type", "SCREEN",
                "mapping", List.of(Map.of("col", 0, "target", "code"), Map.of("col", 1, "target", "name")), "matchOnCode", true,
                "createMissing", true);
        assertThat(owner.post("/api/imports/" + id + "/preview", body).status()).isEqualTo(200);
        TestResponse foreign = other.post("/api/imports/" + id + "/preview", body);
        assertThat(foreign.status()).isEqualTo(404);
        assertThat(foreign.json().path("code").asString()).isEqualTo("NOT_FOUND");
        assertThat(admin().post("/api/imports/" + id + "/commit", body).status()).isEqualTo(404);
        assertThat(other.post("/api/imports/" + UUID.randomUUID() + "/preview", body).status()).isEqualTo(404);
    }

    @Test
    void moreThanFiftyThousandRowsIsTooMany() {
        var rows = new ArrayList<List<Object>>();
        rows.add(row("화면ID"));
        for (int i = 0; i < 50_001; i++) rows.add(row("C" + i));
        UUID up = upload(admin, ItemType.SCREEN, xlsx(sheet("큰 시트", rows.toArray(List[]::new))));
        assertThatThrownBy(() -> imports.preview(admin, up, req(ItemType.SCREEN, map(0, "code"))))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.status()).isEqualTo(HttpStatus.BAD_REQUEST);
                    assertThat(e.code()).isEqualTo("TOO_MANY_ROWS");
                });
        assertThat(itemCount()).isZero();
    }

    @Test
    void numericCellsBecomePlainTextFormulasUseTheirCachedValueAndDatesStayDates() {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "업무번호", "메뉴 경로"),
                row(20261124, new Formula("UPPER(\"x\")", "전표입력"), 101.0, 1.0E20),
                row(new Formula("1+1", 2), "둘", 0.1 + 0.2, null)));
        imports.commit(admin, up, req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, "fields.job_no"), map(3, "fields.menu_path")));
        ItemDto a = byCode(ItemType.SCREEN, "20261124");
        assertThat(a.name()).isEqualTo("전표입력");
        assertThat(a.fields()).containsEntry("job_no", "101").containsEntry("menu_path", "100000000000000000000");
        assertThat(byCode(ItemType.SCREEN, "2").fields()).containsEntry("job_no", "0.3");

        UUID tests = upload(admin, ItemType.UNIT_TEST, xlsx(row("케이스ID", "케이스명", "수행일", "테스트 내용"),
                row("UT1", "케이스", LocalDate.of(2026, 11, 24), new Formula("UPPER(\"y\")", "시나리오")),
                row("UT2", "숫자 날짜", 20261125, null)));
        imports.commit(admin, tests, req(ItemType.UNIT_TEST, map(0, "code"), map(1, "name"), map(2, "fields.tested_on"), map(3, "fields.scenario")));
        assertThat(byCode(ItemType.UNIT_TEST, "UT1").fields()).containsEntry("tested_on", "2026-11-24").containsEntry("scenario", "시나리오");
        assertThat(byCode(ItemType.UNIT_TEST, "UT2").fields()).containsEntry("tested_on", "2026-11-25");

        UUID io = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명"), row("P", "부모")));
        imports.commit(admin, io, req(ItemType.SCREEN, CODE_NAME));
        UUID children = upload(admin, ItemType.SCREEN_IO, xlsx(row("화면ID", "항목ID", "길이", "항목명"), row("P", "LEN", new Formula("6*2", 12), "길이")));
        imports.commit(admin, children, req(ItemType.SCREEN_IO, map(0, "parent"), map(1, "code"), map(2, "fields.length"), map(3, "name")));
        ItemDto child = items.list(project, ItemType.SCREEN_IO, byCode(ItemType.SCREEN, "P").id()).get(0);
        assertThat(new BigDecimal(child.fields().get("length").toString())).isEqualByComparingTo("12");
    }

    @Test
    void aSheetThisAppExportedComesBack_its변경ReadAs현행() {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명", "구분"), row("O1", "하나", "현행"), row("O2", "둘", "변경"),
                row("O3", "셋", "신규")));
        imports.commit(admin, up, req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, "origin")));
        assertThat(byCode(ItemType.SCREEN, "O1").origin()).isEqualTo("CURRENT");
        assertThat(byCode(ItemType.SCREEN, "O2").origin()).as("변경 is 현행 with a BA 요구사항 linked").isEqualTo("CURRENT");
        assertThat(byCode(ItemType.SCREEN, "O3").origin()).isEqualTo("NEW");
    }

    @Test
    void defaultsAreCheckedAndFillNewRows() {
        biz("AC");
        long mg = biz("MG");
        long wings = projects.createSystem(project, "WINGS+").id();
        UserPrincipal ba = member(Role.BA, "MG");
        UUID up = upload(ba, ItemType.SCREEN, xlsx(row("화면ID", "화면명"), row("D1", "기본값")));
        ImportRequest base = req(ItemType.SCREEN, CODE_NAME);

        assertThatThrownBy(() -> imports.preview(ba, up, withDefaults(base, Map.of("biz", biz("AC")))))
                .isInstanceOfSatisfying(ApiException.class, e -> {
                    assertThat(e.status()).isEqualTo(HttpStatus.BAD_REQUEST);
                    assertThat(e.code()).isEqualTo("FORBIDDEN");
                });
        assertThatThrownBy(() -> imports.preview(ba, up, withDefaults(base, Map.of("system", "없는 시스템"))))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("UNKNOWN_SYSTEM"));
        assertThatThrownBy(() -> imports.preview(ba, up, withDefaults(base, Map.of("origin", "옛날"))))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_ORIGIN"));
        assertThatThrownBy(() -> imports.preview(ba, up, withDefaults(base, Map.of("owner", "admin"))))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_REQUEST"));

        imports.commit(ba, up, withDefaults(base, Map.of("biz", "MG", "system", wings, "origin", "신규")));
        ItemDto d1 = byCode(ItemType.SCREEN, "D1");
        assertThat(d1.bizId()).isEqualTo(mg);
        assertThat(d1.systemId()).isEqualTo(wings);
        assertThat(d1.origin()).isEqualTo("NEW");
    }

    @Test
    void duplicateCodesInTheFileAndSkipRules() {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명"), row("A1", "가"), row(null, null), row("A1", "가 또"),
                row("A2 샘플", "건너뜀"), row(null, "코드 없는 화면"), row("", " ")));
        ImportRequest r = new ImportRequest(0, 1, 2, ItemType.SCREEN, List.of(CODE_NAME), true, true, Map.of(), "샘플", null);
        ImportPreview p = imports.preview(admin, up, r);
        // row 3 and row 7 are blank: not shown at all
        assertThat(p.rows()).extracting(ImportPreview.Row::rowNum).containsExactly(2, 4, 5, 6);
        assertThat(actions(p)).containsExactly("CREATE", "ERROR", "SKIP", "CREATE");
        assertThat(rowAt(p, 4).errors()).extracting(ImportPreview.Error::code).containsExactly("DUPLICATE_CODE");
        assertThat(rowAt(p, 5).note()).contains("샘플");
        assertThat(rowAt(p, 6).code()).isNull();
        imports.commit(admin, up, r);
        assertThat(list(ItemType.SCREEN)).extracting(ItemDto::name).containsExactly("가", "코드 없는 화면");

        // createMissing false: an unknown code is skipped; matchOnCode false: a code already there is an error
        UUID again = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명"), row("A1", "가"), row("ZZ", "없는 화면")));
        ImportPreview noCreate = imports.preview(admin, again, new ImportRequest(0, 1, 2, ItemType.SCREEN, List.of(CODE_NAME), true, false,
                Map.of(), null, null));
        assertThat(actions(noCreate)).containsExactly("SKIP", "SKIP");
        assertThat(rowAt(noCreate, 3).note()).isEqualTo("목록에 없는 항목");
        ImportPreview noMatch = imports.preview(admin, again, new ImportRequest(0, 1, 2, ItemType.SCREEN, List.of(CODE_NAME), false, true,
                Map.of(), null, null));
        assertThat(actions(noMatch)).containsExactly("ERROR", "CREATE");
        assertThat(rowAt(noMatch, 2).errors()).extracting(ImportPreview.Error::code).containsExactly("DUPLICATE_CODE");
    }

    @Test
    void cellsThatAreNoCodesInAnUpdateOnlyImportAreSkippedNotErrors() {
        create(ItemType.SCREEN, Map.of("code", "A1", "name", "가"));
        String longText = "긴".repeat(150);
        byte[] file = xlsx(row("화면ID", "화면명"), row("A1", "가 고침"), row("화면\nID", "줄바꿈 라벨"), row("화면\tID", "탭 라벨"),
                row(longText, "긴 글"));
        UUID up = upload(admin, ItemType.SCREEN, file);
        ImportRequest updateOnly = new ImportRequest(0, 1, 2, ItemType.SCREEN, List.of(map(0, "code"), map(1, "name")), true, false, Map.of(),
                null, null);
        ImportPreview p = imports.preview(admin, up, updateOnly);
        assertThat(actions(p)).containsExactly("UPDATE", "SKIP", "SKIP", "SKIP");
        assertThat(p.rows().subList(1, 4)).allSatisfy(x -> assertThat(x.note()).isEqualTo("목록에 없는 항목"));
        assertThat(p.summary().error()).isZero();

        // a row that would add the item still has its code checked
        ImportPreview adding = imports.preview(admin, up, new ImportRequest(0, 1, 2, ItemType.SCREEN, updateOnly.mapping(), true, true,
                Map.of(), null, null));
        assertThat(actions(adding)).containsExactly("UPDATE", "ERROR", "ERROR", "ERROR");
        assertThat(adding.rows().subList(1, 4)).allSatisfy(x -> assertThat(x.errors()).extracting(ImportPreview.Error::code)
                .containsExactly("INVALID_CODE"));
    }

    @Test
    void badRequestsAreRefusedUpFront() {
        UUID up = upload(admin, ItemType.SCREEN_IO, xlsx(row("화면ID", "항목ID"), row("P", "C")));
        assertThatThrownBy(() -> imports.preview(admin, up, req(ItemType.SCREEN_IO, map(1, "code"))))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_MAPPING"));
        assertThatThrownBy(() -> imports.preview(admin, up, req(ItemType.SCREEN, map(0, "fields.nope"))))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("UNKNOWN_FIELD"));
        assertThatThrownBy(() -> imports.preview(admin, up, req(ItemType.SCREEN, map(0, "code"), map(1, "code"))))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_MAPPING"));
        assertThatThrownBy(() -> imports.preview(admin, up, req(ItemType.SCREEN, map(0, "fields.functions=없는 기능"))))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("UNKNOWN_FIELD"));
        assertThatThrownBy(() -> imports.preview(admin, up, new ImportRequest(5, 1, 2, ItemType.SCREEN, List.of(map(0, "code")), true, true,
                Map.of(), null, null))).isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_REQUEST"));
        assertThatThrownBy(() -> imports.preview(admin, up, new ImportRequest(0, 2, 2, ItemType.SCREEN, List.of(map(0, "code")), true, true,
                Map.of(), null, null))).isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.code()).isEqualTo("INVALID_REQUEST"));
    }

    @Test
    void anUploadUnusedForAnHourIsCleanedUp() {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID"), row("A")));
        Path file = TempStorage.dir().resolve("imports").resolve(up + ".xlsx");
        clock.advance(Duration.ofMinutes(50));
        imports.preview(admin, up, req(ItemType.SCREEN, map(0, "code"))); // a use keeps it another hour
        clock.advance(Duration.ofMinutes(50));
        sessions.sweep();
        assertThat(file).exists();
        clock.advance(Duration.ofMinutes(11));
        sessions.sweep();
        assertThat(file).doesNotExist();
        assertThatThrownBy(() -> imports.preview(admin, up, req(ItemType.SCREEN, map(0, "code"))))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.NOT_FOUND));
    }

    @Test
    void aCommittedUploadIsGone() throws Exception {
        UUID up = upload(admin, ItemType.SCREEN, xlsx(row("화면ID", "화면명"), row("ONCE", "한 번")));
        imports.commit(admin, up, req(ItemType.SCREEN, CODE_NAME));
        assertThat(Files.exists(TempStorage.dir().resolve("imports").resolve(up + ".xlsx"))).isFalse();
        assertThatThrownBy(() -> imports.commit(admin, up, req(ItemType.SCREEN, CODE_NAME)))
                .isInstanceOfSatisfying(ApiException.class, e -> assertThat(e.status()).isEqualTo(HttpStatus.NOT_FOUND));
        assertThat(list(ItemType.SCREEN)).hasSize(1);
    }

    /** Ruling: measure a 5,000-row commit. One batch, one event, and the list's viewers get {@code reload}. */
    @Test
    void fiveThousandRowCommitIsOneBatchAndListsReload() {
        var rows = new ArrayList<List<Object>>();
        rows.add(row("화면ID", "화면명", "화면유형", "메뉴 경로", "기능 구분"));
        for (int i = 0; i < 5000; i++) rows.add(row(String.format("BIG%05d", i), "대량 화면 " + i, "조회", "메뉴>" + i, "조회, 출력"));
        UUID up = upload(admin, ItemType.SCREEN, xlsx(sheet("대량", rows.toArray(List[]::new))));
        ImportRequest r = req(ItemType.SCREEN, map(0, "code"), map(1, "name"), map(2, "fields.screen_type"), map(3, "fields.menu_path"),
                map(4, "fields.functions"));

        TestWs ws = admin().ws();
        sockets.add(ws);
        ws.send(Map.of("t", "hello", "build", "dev"));
        ws.poll("hello", WAIT);
        var sub = new java.util.LinkedHashMap<String, Object>();
        sub.put("t", "sub");
        sub.put("project", project);
        sub.put("type", "SCREEN");
        sub.put("parent", null);
        ws.send(sub);
        ws.send(Map.of("t", "ping"));
        ws.poll("pong", WAIT);

        long previewStart = System.nanoTime();
        ImportPreview p = imports.preview(admin, up, r);
        long previewMs = (System.nanoTime() - previewStart) / 1_000_000;
        assertThat(p.summary().create()).isEqualTo(5000);
        long start = System.nanoTime();
        ImportResult res = imports.commit(admin, up, r);
        long ms = (System.nanoTime() - start) / 1_000_000;
        System.out.println("IMPORT_TIMING preview of 5000 rows: " + previewMs + " ms; commit of 5000 rows: " + ms + " ms");
        assertThat(res.summary().create()).isEqualTo(5000);
        assertThat(list(ItemType.SCREEN)).hasSize(5000);
        assertThat(events.stream(ItemsChangedEvent.class).filter(e -> e.projectId() == project).toList()).singleElement()
                .satisfies(e -> assertThat(e.result().batchId()).isEqualTo(res.batchId()));
        JsonNode reload = ws.poll("reload", WAIT);
        assertThat(reload.path("project").asLong()).isEqualTo(project);
        assertThat(reload.path("type").asString()).isEqualTo("SCREEN");
        assertThat(ms).isLessThan(120_000);
    }
}
