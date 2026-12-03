package req.analysis;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.Row;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.auth.UserDirectory;
import req.change.ChangeReactor;
import req.doc.DocImports;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * A1: a 현행 분석 file checked whole, written in the background and marked AI 작성 · 검토 전; a BA of the 업무 confirms
 * it; a rerun updates what is still the import's and proposes the rest; the same file twice changes nothing.
 */
class AnalysisImportTest extends IntegrationTest {

    @Autowired DocImports docs;
    @Autowired UserDirectory directory;
    @Autowired ChangeReactor reactor;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    long p;
    String biz;
    String other;
    String k;
    TestSession ba;

    @BeforeEach
    void setUp() {
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        k = UUID.randomUUID().toString().substring(0, 6).toUpperCase();
        biz = "AN" + k;
        other = "AO" + k;
        ba = user(Role.BA, biz);
        user(Role.BA, other); // makes the other 업무
    }

    // ---- the file

    private Map<String, Object> file(List<Map<String, Object>> items) {
        Map<String, Object> f = new LinkedHashMap<>();
        f.put("fileName", "wings.zip");
        f.put("format", "req-analysis/1");
        f.put("analyzedAt", "2026-12-01");
        f.put("items", items);
        return f;
    }

    private Map<String, Object> screen(String code, String name, String content, Map<String, Object> extra) {
        Map<String, Object> fields = new LinkedHashMap<>();
        fields.put("화면유형", "조회");
        fields.put("content", content);
        Map<String, Object> it = new LinkedHashMap<>();
        it.put("file", "screens.json");
        it.put("type", "화면");
        it.put("biz", biz);
        it.put("code", code);
        it.put("name", name);
        it.put("fields", fields);
        it.putAll(extra);
        return it;
    }

    private Map<String, Object> program(String code) {
        Map<String, Object> it = new LinkedHashMap<>();
        it.put("file", "programs.json");
        it.put("type", "PROGRAM");
        it.put("biz", biz);
        it.put("code", code);
        it.put("name", "프로그램 " + code);
        it.put("fields", Map.of("program_type", "온라인", "description", "조회합니다."));
        return it;
    }

    private static Map<String, Object> doc(String heading, String chipLabel) {
        List<Object> para = new ArrayList<>();
        para.add(Map.of("type", "text", "text", heading + " 화면은 "));
        if (chipLabel != null) para.add(Map.of("type", "itemMention", "attrs", Map.of("id", -1, "label", chipLabel)));
        para.add(Map.of("type", "text", "text", "을 부릅니다."));
        return Map.of("type", "doc", "content", List.of(
                Map.of("type", "heading", "attrs", Map.of("level", 1), "content", List.of(Map.of("type", "text", "text", heading))),
                Map.of("type", "paragraph", "content", para)));
    }

    private Map<String, Object> document(String heading, String pgm) {
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("file", "docs/" + heading + ".md");
        d.put("markdown", "# " + heading + "\n\n" + heading + " 화면은 [" + pgm + "](item:프로그램/" + pgm + ")을 부릅니다.\n");
        d.put("doc", doc(heading, pgm));
        d.put("refs", List.of(Map.of("id", -1, "type", "프로그램", "code", pgm)));
        return d;
    }

    private List<Map<String, Object>> sample(String content2) {
        String pgm = k + "-PGM-1";
        Map<String, Object> s1 = screen(k + "-SCR-1", "사용자 조회", "사용자를 찾습니다.", Map.of(
                "children", List.of(Map.of("code", "USER_ID", "name", "사용자ID", "fields", Map.of("입출력", "입력", "data_type", "VARCHAR", "length", 8)),
                        Map.of("code", "USER_NM", "name", "사용자명", "fields", Map.of("입출력", "출력"))),
                "links", Map.of("사용", List.of(pgm)),
                "document", document("사용자 조회", pgm)));
        Map<String, Object> s2 = screen(k + "-SCR-2", "사용자 등록", content2, Map.of());
        Map<String, Object> s3 = screen(k + "-SCR-3", "사용자 삭제", "사용자를 지웁니다.", Map.of());
        return List.of(s1, s2, s3, program(pgm));
    }

    private JsonNode upload(TestSession s, Map<String, Object> f) {
        TestResponse r = s.post("/api/projects/" + p + "/analysis", f);
        assertThat(r.status()).as(r.json() == null ? "" : r.json().toString()).isEqualTo(200);
        JsonNode run = r.json();
        long id = run.get("id").asLong();
        for (int i = 0; i < 300 && !Set.of("DONE", "FAILED", "INVALID").contains(run.get("state").asString()); i++) {
            sleep(100);
            run = s.get("/api/analysis/" + id).json();
        }
        return run;
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private long id(String type, String code) {
        return jdbc.sql("select id from item where project_id = ? and item_type = ? and code = ? and deleted_at is null").param(p).param(type)
                .param(code).query(Long.class).single();
    }

    private JsonNode list(String type) {
        return admin().get("/api/projects/" + p + "/items?type=" + type).json();
    }

    private List<Long> unreviewed(String type) {
        List<Long> out = new ArrayList<>();
        list(type).get("analysis").get("unreviewed").forEach(n -> out.add(n.asLong()));
        return out;
    }

    private JsonNode proposals(String type, long itemId) {
        return list(type).get("analysis").get("proposals").get(String.valueOf(itemId));
    }

    private String field(long itemId, String key) {
        return jdbc.sql("select fields ->> ? from item where id = ?").param(key).param(itemId).query(String.class).single();
    }

    private int historyRows(long itemId) {
        return jdbc.sql("select count(*) from item_history where item_id = ?").param(itemId).query(Integer.class).single();
    }

    // ---- the check

    @Test
    @SuppressWarnings("unchecked")
    void theWholeFileIsCheckedAndEachProblemSaysWhere() {
        Map<String, Object> bad = screen(k + "-SCR-9", "이상한 화면", "내용", Map.of("links", Map.of("사용", List.of("NO-SUCH")),
                "children", List.of(Map.of("code", "A", "name", "에이", "fields", Map.of("없는필드", 1)))));
        ((Map<String, Object>) bad.get("fields")).put("화면유형", "모름");
        Map<String, Object> noCode = screen("", "코드 없음", "내용", Map.of());
        noCode.put("index", 4);
        Map<String, Object> elsewhere = screen(k + "-SCR-8", "남의 화면", "내용", Map.of());
        elsewhere.put("biz", other);
        Map<String, Object> unknownType = screen(k + "-X", "요구사항", "내용", Map.of());
        unknownType.put("type", "BA_REQ");
        Map<String, Object> missingRequired = screen(k + "-SCR-7", "필수 빠짐", "내용", Map.of());
        ((Map<String, Object>) missingRequired.get("fields")).remove("content");

        JsonNode run = upload(ba, file(List.of(bad, noCode, elsewhere, unknownType, missingRequired)));

        assertThat(run.get("state").asString()).isEqualTo("INVALID");
        List<String> problems = new ArrayList<>();
        run.get("problems").forEach(n -> problems.add(n.get("file").asString() + " | " + n.get("item").asString() + " | " + n.get("field").asString()
                + " | " + n.get("message").asString()));
        assertThat(problems).anySatisfy(s -> assertThat(s).startsWith("screens.json | " + k + "-SCR-9 | fields.화면유형 | 화면유형: "))
                .anySatisfy(s -> assertThat(s).startsWith("screens.json | " + k + "-SCR-9 | links.사용 | 사용의 코드를 찾을 수 없습니다: NO-SUCH"))
                .anySatisfy(s -> assertThat(s).isEqualTo("screens.json | " + k + "-SCR-9 | children[0] A fields.없는필드 | 템플릿에 없는 칸입니다: 없는필드."))
                .anySatisfy(s -> assertThat(s).isEqualTo("screens.json | items[4] | code | code가 없습니다."))
                .anySatisfy(s -> assertThat(s).startsWith("screens.json | " + k + "-SCR-8 | biz | 이 업무의 항목을 가져올 권한이 없습니다"))
                .anySatisfy(s -> assertThat(s).startsWith("screens.json | " + k + "-X | type | 가져올 수 없는 유형입니다: BA_REQ."))
                .anySatisfy(s -> assertThat(s).isEqualTo("screens.json | " + k + "-SCR-7 | fields.content | 필수 칸이 비어 있습니다: 화면 내용."));
        assertThat(jdbc.sql("select count(*) from item where code like ?").param(k + "-%").query(Integer.class).single()).isZero();

        TestResponse xlsx = ba.get("/api/analysis/" + run.get("id").asLong() + "/errors");
        assertThat(xlsx.status()).isEqualTo(200);
        assertThat(xlsx.header("Content-Disposition")).contains(".xlsx");
        assertThat(xlsx.body().length).isGreaterThan(100);
    }

    /** docs/import/analysis-sample.json as written, in this test's 업무; its document is read in the browser (read.test.ts). */
    @Test
    @SuppressWarnings("unchecked")
    void theDocumentedSampleImports() throws IOException {
        String text = Files.readString(Path.of("../docs/import/analysis-sample.json"));
        for (String code : List.of("SCR-MG-0001", "PGM-MG-0001", "TB_MRGN")) text = text.replace(code, k + "-" + code);
        Map<String, Object> f = JSON.readValue(text, LinkedHashMap.class);
        for (Map<String, Object> it : (List<Map<String, Object>>) f.get("items")) {
            it.put("biz", biz);
            it.remove("system");
            it.remove("document");
        }
        f.put("fileName", "analysis-sample.json");
        JsonNode run = upload(ba, f);
        assertThat(run.get("state").asString()).as(run.toString()).isEqualTo("DONE");
        assertThat(run.get("summary").get("created").asInt()).isEqualTo(3);
        assertThat(run.get("summary").get("links").asInt()).isEqualTo(2);
        long table = id("TABLE", k + "-TB_MRGN");
        assertThat(jdbc.sql("select count(*) from item where parent_id = ? and deleted_at is null").param(table).query(Integer.class).single()).isEqualTo(2);
        assertThat(field(id("SCREEN", k + "-SCR-MG-0001"), "functions")).isEqualTo("[\"조회\", \"출력\"]");
    }

    @Test
    void wrongFormatAndDateAreProblemsOfTheFile() {
        Map<String, Object> f = file(sample("등록합니다."));
        f.put("format", "something/2");
        f.put("analyzedAt", "어제");
        JsonNode run = upload(ba, f);
        assertThat(run.get("state").asString()).isEqualTo("INVALID");
        List<String> fields = new ArrayList<>();
        run.get("problems").forEach(n -> fields.add(n.get("file").asString() + ":" + n.get("field").asString()));
        assertThat(fields).contains("wings.zip:format", "wings.zip:analyzedAt");
    }

    // ---- writing and the marks

    @Test
    void anImportWritesItemsChildRowsLinksAndDocumentsMarkedForReview() {
        JsonNode run = upload(ba, file(sample("등록합니다.")));
        assertThat(run.get("state").asString()).as(run.toString()).isEqualTo("DONE");
        assertThat(run.get("summary").get("created").asInt()).isEqualTo(4);
        assertThat(run.get("done").asInt()).isEqualTo(run.get("total").asInt());

        long s1 = id("SCREEN", k + "-SCR-1");
        long pgm = id("PROGRAM", k + "-PGM-1");
        assertThat(field(s1, "content")).isEqualTo("사용자를 찾습니다.");
        assertThat(jdbc.sql("select origin from item where id = ?").param(s1).query(String.class).single()).isEqualTo("CURRENT");
        assertThat(jdbc.sql("select count(*) from item where parent_id = ? and deleted_at is null").param(s1).query(Integer.class).single()).isEqualTo(2);
        assertThat(jdbc.sql("select count(*) from link where from_id = ? and to_id = ? and link_type = 'USES'").param(s1).param(pgm).query(Integer.class)
                .single()).isOne();
        // the document: readable copy with the chip resolved, the markdown's link the item's path
        String readable = jdbc.sql("select readable::text from doc where item_id = ?").param(s1).query(String.class).single();
        assertThat(readable).contains("\"id\": " + pgm).contains("사용자 조회");
        assertThat(jdbc.sql("select markdown from doc where item_id = ?").param(s1).query(String.class).single()).contains("(/items/" + pgm + ")");
        assertThat(jdbc.sql("select count(*) from doc_update where item_id = ?").param(s1).query(Integer.class).single()).isOne();

        // marks: in the list, every item the import wrote; its child rows in theirs
        assertThat(unreviewed("SCREEN")).contains(s1, id("SCREEN", k + "-SCR-2"), id("SCREEN", k + "-SCR-3"));
        assertThat(unreviewed("PROGRAM")).contains(pgm);
        assertThat(admin().get("/api/projects/" + p + "/items?type=SCREEN_IO&parent=" + s1).json().get("analysis").get("unreviewed")).hasSize(2);
        JsonNode mark = ba.get("/api/items/" + s1 + "/analysis").json();
        assertThat(mark.get("unreviewed").asBoolean()).isTrue();
        assertThat(mark.get("run").asString()).isEqualTo("현행 분석 2026-12-01");
        List<String> fields = new ArrayList<>();
        mark.get("fields").forEach(n -> fields.add(n.asString()));
        assertThat(fields).contains("name", "fields.screen_type", "fields.content", "link:USES:out");
        assertThat(mark.get("document").asBoolean()).isTrue();

        // 이력 says which import wrote it
        List<String> causes = jdbc.sql("select distinct cause from item_history where item_id = ?").param(s1).query(String.class).list();
        assertThat(causes).allSatisfy(c -> assertThat(c).startsWith("ANALYSIS:" + run.get("id").asLong() + ":현행 분석 2026-12-01"));
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and field = 'document' and cause like 'ANALYSIS:%'").param(s1)
                .query(Integer.class).single()).isOne();
        assertThat(jdbc.sql("select count(*) from import_batch b join item_history h on h.batch_id = b.batch_id where h.item_id = ?").param(s1)
                .query(Integer.class).single()).isPositive();
    }

    /**
     * D1: the import writes as an import, as an Excel import does: its edits, links and documents keep no change summary,
     * raise no 영향확인 and send no note, even on items someone owns. Its changes queue for the flow lane only.
     */
    @Test
    void aRerunTellsNobodyAndRaisesNothingOnItemsSomeoneOwns() {
        assertThat(upload(ba, file(sample("등록합니다."))).get("state").asString()).isEqualTo("DONE");
        TestSession dev = user(Role.DEV, biz);
        long devId = dev.get("/api/auth/me").json().path("id").asLong();
        List<Long> owned = List.of(id("SCREEN", k + "-SCR-1"), id("SCREEN", k + "-SCR-2"), id("PROGRAM", k + "-PGM-1"));
        for (long item : owned) jdbc.sql("update item set owner_ids = array_remove(array[?::bigint], null) where id = ?").param(devId).param(item).update();
        reactor.drainNow();
        long flags = jdbc.sql("select count(*) from impact_flag").query(Long.class).single();
        long queued = jdbc.sql("select coalesce(max(id), 0) from change_queue").query(Long.class).single();

        List<Map<String, Object>> again = new ArrayList<>(sample("새로 등록합니다."));
        again.set(1, screen(k + "-SCR-2", "사용자 등록", "새로 등록합니다.", Map.of("links", Map.of("사용", List.of(k + "-PGM-1")))));
        JsonNode run = upload(ba, file(again));
        assertThat(run.get("state").asString()).as(run.toString()).isEqualTo("DONE");
        assertThat(field(owned.get(1), "content")).isEqualTo("새로 등록합니다.");
        assertThat(jdbc.sql("select count(*) from change_queue where id > ? and lane <> 'FLOW'").param(queued).query(Long.class).single())
                .as("an import's changes go to the flow lane only").isZero();
        reactor.drainNow();

        assertThat(jdbc.sql("select count(*) from impact_flag").query(Long.class).single()).isEqualTo(flags);
        assertThat(jdbc.sql("select count(*) from notification where user_id = ?").param(devId).query(Long.class).single()).isZero();
    }

    @Test
    void aBaConfirmsSeveralItemsAndTheirRowsAndOriginStaysCurrent() {
        upload(ba, file(sample("등록합니다.")));
        long s1 = id("SCREEN", k + "-SCR-1");
        long s2 = id("SCREEN", k + "-SCR-2");
        long s3 = id("SCREEN", k + "-SCR-3");

        TestResponse r = ba.post("/api/projects/" + p + "/analysis/review", Map.of("ids", List.of(s1, s2)));
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().get("reviewed").asInt()).isEqualTo(2);

        assertThat(unreviewed("SCREEN")).doesNotContain(s1, s2).contains(s3);
        assertThat(admin().get("/api/projects/" + p + "/items?type=SCREEN_IO&parent=" + s1).json().get("analysis").get("unreviewed")).isEmpty();
        JsonNode mark = ba.get("/api/items/" + s1 + "/analysis").json();
        assertThat(mark.get("unreviewed").asBoolean()).isFalse();
        assertThat(mark.get("reviewedAt").isNull()).isFalse();
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and op = 'EVENT' and field = 'review'").param(s1).query(Integer.class)
                .single()).isOne();
        assertThat(jdbc.sql("select origin from item where id = ?").param(s1).query(String.class).single()).isEqualTo("CURRENT");
        assertThat(jdbc.sql("select status from item where id = ?").param(s1).query(String.class).single())
                .isEqualTo(jdbc.sql("select status from item where id = ?").param(s3).query(String.class).single());

        // twice is once
        assertThat(ba.post("/api/projects/" + p + "/analysis/review", Map.of("ids", List.of(s1))).json().get("reviewed").asInt()).isZero();

        // 엑셀 내보내기 has the list's two columns: AI 검토 전 and 제안
        TestResponse x = ba.post("/api/projects/" + p + "/export",
                Map.of("type", "SCREEN", "itemIds", List.of(s1, s3), "columns", List.of("code", "count:ai", "count:proposals")));
        assertThat(x.status()).isEqualTo(200);
        assertThat(sheet(x.body(), 3)).containsExactly(List.of("화면ID", "AI 검토 전", "제안"), List.of(k + "-SCR-1", "", ""),
                List.of(k + "-SCR-3", "1", ""));

        // 현황: 검토율 per 업무
        JsonNode status = ba.get("/api/projects/" + p + "/status").json();
        long bizId = jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(biz).query(Long.class).single();
        JsonNode screens = null;
        for (JsonNode n : status.get("reviews")) if (n.get("bizId").asLong() == bizId && n.get("type").asString().equals("SCREEN")) screens = n;
        assertThat(screens).isNotNull();
        assertThat(screens.get("items").asInt()).isEqualTo(3);
        assertThat(screens.get("reviewed").asInt()).isEqualTo(2);
    }

    @Test
    void onlyAdminOrABaOfTheBizUploadsAndConfirms() {
        upload(ba, file(sample("등록합니다.")));
        long s1 = id("SCREEN", k + "-SCR-1");
        TestSession otherBa = user(Role.BA, other);
        TestSession dev = user(Role.DEV, biz);
        assertThat(otherBa.post("/api/projects/" + p + "/analysis/review", Map.of("ids", List.of(s1))).status()).isEqualTo(403);
        assertThat(dev.post("/api/projects/" + p + "/analysis/review", Map.of("ids", List.of(s1))).status()).isEqualTo(403);
        assertThat(dev.post("/api/projects/" + p + "/analysis", file(sample("x"))).status()).isEqualTo(403);
        JsonNode run = upload(otherBa, file(sample("등록합니다.")));
        assertThat(run.get("state").asString()).isEqualTo("INVALID");
        assertThat(run.get("problems").get(0).get("field").asString()).isEqualTo("biz");
        assertThat(admin().post("/api/projects/" + p + "/analysis/review", Map.of("ids", List.of(s1))).status()).isEqualTo(200);
    }

    // ---- running it again

    @Test
    void theSameFileTwiceChangesNothing() {
        upload(ba, file(sample("등록합니다.")));
        long s1 = id("SCREEN", k + "-SCR-1");
        long s2 = id("SCREEN", k + "-SCR-2");
        int h1 = historyRows(s1);
        int h2 = historyRows(s2);
        int updates = jdbc.sql("select count(*) from doc_update where item_id = ?").param(s1).query(Integer.class).single();
        int links = jdbc.sql("select count(*) from link where from_id = ?").param(s1).query(Integer.class).single();

        JsonNode again = upload(ba, file(sample("등록합니다.")));

        assertThat(again.get("state").asString()).isEqualTo("DONE");
        assertThat(again.get("summary").get("created").asInt()).isZero();
        assertThat(again.get("summary").get("proposed").asInt()).isZero();
        assertThat(historyRows(s1)).isEqualTo(h1);
        assertThat(historyRows(s2)).isEqualTo(h2);
        assertThat(jdbc.sql("select count(*) from doc_update where item_id = ?").param(s1).query(Integer.class).single()).isEqualTo(updates);
        assertThat(jdbc.sql("select count(*) from link where from_id = ?").param(s1).query(Integer.class).single()).isEqualTo(links);
        assertThat(list("SCREEN").get("analysis").get("proposals").has(String.valueOf(s1))).isFalse();
    }

    @Test
    void aRerunUpdatesWhatIsStillTheImportsAndProposesTheRest() {
        upload(ba, file(sample("등록합니다.")));
        long s1 = id("SCREEN", k + "-SCR-1");
        long s2 = id("SCREEN", k + "-SCR-2");
        long s3 = id("SCREEN", k + "-SCR-3");
        // confirmed: s1; a person's edit: s2's 화면 내용
        ba.post("/api/projects/" + p + "/analysis/review", Map.of("ids", List.of(s1)));
        TestResponse edit = ba.post("/api/projects/" + p + "/batch", Map.of("edits", List.of(Map.of("itemId", s2, "field", "fields.content", "value", "사람이 고친 내용"))));
        assertThat(edit.status()).isEqualTo(200);

        List<Map<String, Object>> better = new ArrayList<>(sample("새 사용자를 등록합니다."));
        better.set(0, withField(better.get(0), "content", "사용자를 이름으로 찾습니다."));
        better.set(2, withField(better.get(2), "content", "사용자를 휴지통으로 옮깁니다."));
        JsonNode run = upload(ba, file(better));
        assertThat(run.get("state").asString()).isEqualTo("DONE");

        // a confirmed item keeps its value and shows the proposal
        assertThat(field(s1, "content")).isEqualTo("사용자를 찾습니다.");
        assertThat(proposals("SCREEN", s1).get("fields.content").asString()).isEqualTo("사용자를 이름으로 찾습니다.");
        // a person's field keeps its value and shows the proposal
        assertThat(field(s2, "content")).isEqualTo("사람이 고친 내용");
        assertThat(proposals("SCREEN", s2).get("fields.content").asString()).isEqualTo("새 사용자를 등록합니다.");
        // untouched: updated in place, no proposal
        assertThat(field(s3, "content")).isEqualTo("사용자를 휴지통으로 옮깁니다.");
        assertThat(proposals("SCREEN", s3)).isNull();
        assertThat(jdbc.sql("select cause from item_history where item_id = ? and field = 'fields.content' order by id desc limit 1").param(s3)
                .query(String.class).single()).startsWith("ANALYSIS:" + run.get("id").asLong() + ":");

        // the person's edit is theirs: 정보 no longer calls it AI 작성
        List<String> aiFields = new ArrayList<>();
        ba.get("/api/items/" + s2 + "/analysis").json().get("fields").forEach(n -> aiFields.add(n.asString()));
        assertThat(aiFields).doesNotContain("fields.content").contains("name");

        // apply one, dismiss the other; the dismissed one stays dismissed when the file comes again
        assertThat(ba.post("/api/items/" + s1 + "/analysis/apply", Map.of("field", "fields.content")).status()).isEqualTo(200);
        assertThat(field(s1, "content")).isEqualTo("사용자를 이름으로 찾습니다.");
        assertThat(jdbc.sql("select cause from item_history where item_id = ? and field = 'fields.content' order by id desc limit 1").param(s1)
                .query(String.class).single()).startsWith("PROPOSAL:");
        assertThat(ba.post("/api/items/" + s2 + "/analysis/dismiss", Map.of("field", "fields.content")).status()).isEqualTo(200);
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and op = 'EVENT' and field = 'proposal'").param(s2).query(Integer.class)
                .single()).isOne();
        upload(ba, file(better));
        assertThat(proposals("SCREEN", s2)).isNull();
        assertThat(proposals("SCREEN", s1)).isNull();
        assertThat(field(s2, "content")).isEqualTo("사람이 고친 내용");
    }

    @Test
    void aDocumentSomeoneWroteInGetsTheNewAnalysisAsANamedVersion() {
        upload(ba, file(sample("등록합니다.")));
        long s1 = id("SCREEN", k + "-SCR-1");
        String pgm = k + "-PGM-1";
        // someone writes in the document after the import
        long person = jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single();
        docs.replace(s1, doc("사람이 쓴 문서", null), "# 사람이 쓴 문서", person, null, springClock.instant());
        int updates = jdbc.sql("select count(*) from doc_update where item_id = ?").param(s1).query(Integer.class).single();

        List<Map<String, Object>> better = new ArrayList<>(sample("등록합니다."));
        Map<String, Object> s = new LinkedHashMap<>(better.get(0));
        s.put("document", document("사용자 조회 개정", pgm));
        better.set(0, s);
        upload(ba, file(better));

        assertThat(jdbc.sql("select count(*) from doc_update where item_id = ?").param(s1).query(Integer.class).single()).isEqualTo(updates);
        assertThat(jdbc.sql("select text from doc where item_id = ?").param(s1).query(String.class).single()).contains("사람이 쓴 문서");
        JsonNode named = ba.get("/api/items/" + s1 + "/document/named").json();
        assertThat(named).hasSize(1);
        assertThat(named.get(0).get("name").asString()).isEqualTo("현행 분석 2026-12-01");
        TestResponse data = ba.get("/api/items/" + s1 + "/document/named/" + named.get(0).get("id").asLong());
        assertThat(data.status()).isEqualTo(200);
        assertThat(data.body().length).isGreaterThan(20);
        assertThat(proposals("SCREEN", s1).get("document").get("name").asString()).isEqualTo("현행 분석 2026-12-01");
        // restored in 버전 기록, the editor writes it as the person's edit: apply only drops the proposal
        assertThat(user(Role.BA, other).post("/api/items/" + s1 + "/analysis/apply", Map.of("field", "document")).status()).isEqualTo(403);
        assertThat(ba.post("/api/items/" + s1 + "/analysis/apply", Map.of("field", "document")).status()).isEqualTo(200);
        assertThat(proposals("SCREEN", s1)).isNull();
        assertThat(jdbc.sql("select count(*) from doc_update where item_id = ?").param(s1).query(Integer.class).single()).isEqualTo(updates);

        // the earlier analysis again: still someone's document, so a second named version
        upload(ba, file(sample("등록합니다.")));
        assertThat(jdbc.sql("select count(*) from doc_named_version where item_id = ?").param(s1).query(Integer.class).single()).isEqualTo(2);
    }

    @Test
    void anUntouchedDocumentIsReplacedInPlace() {
        upload(ba, file(sample("등록합니다.")));
        long s1 = id("SCREEN", k + "-SCR-1");
        String pgm = k + "-PGM-1";
        List<Map<String, Object>> better = new ArrayList<>(sample("등록합니다."));
        Map<String, Object> s = new LinkedHashMap<>(better.get(0));
        s.put("document", document("사용자 조회 개정", pgm));
        better.set(0, s);
        upload(ba, file(better));
        assertThat(jdbc.sql("select count(*) from doc_update where item_id = ?").param(s1).query(Integer.class).single()).isEqualTo(2);
        String text = jdbc.sql("select text from doc where item_id = ?").param(s1).query(String.class).single();
        assertThat(text).contains("사용자 조회 개정").doesNotContain("사용자 조회 화면은");
        assertThat(jdbc.sql("select count(*) from doc_named_version where item_id = ?").param(s1).query(Integer.class).single()).isZero();
    }

    @Test
    void aRunStoppedRightAfterADocumentWasWrittenResumesWithoutANamedVersionOfIt() {
        upload(ba, file(sample("등록합니다.")));
        long s1 = id("SCREEN", k + "-SCR-1");
        String pgm = k + "-PGM-1";
        List<Map<String, Object>> better = new ArrayList<>(sample("등록합니다."));
        Map<String, Object> s = new LinkedHashMap<>(better.get(0));
        s.put("document", document("사용자 조회 개정", pgm));
        better.set(0, s);
        // the server stops between the document's write and its chunk's commit
        String fn = "f1_stop_" + k.toLowerCase();
        jdbc.sql("create function " + fn + "() returns trigger language plpgsql as $$ begin raise exception 'stopped'; end $$").update();
        jdbc.sql("create trigger " + fn + " before update on analysis_item for each row when (new.item_id = " + s1
                + " and new.doc_hash is distinct from old.doc_hash) execute function " + fn + "()").update();
        JsonNode run;
        try {
            run = upload(ba, file(better));
        } finally {
            jdbc.sql("drop trigger " + fn + " on analysis_item").update();
            jdbc.sql("drop function " + fn + "()").update();
        }
        assertThat(run.get("state").asString()).isEqualTo("FAILED");
        assertThat(jdbc.sql("select text from doc where item_id = ?").param(s1).query(String.class).single()).contains("사용자 조회 개정");

        long runId = run.get("id").asLong();
        TestResponse resumed = ba.post("/api/analysis/" + runId + "/resume", Map.of());
        assertThat(resumed.status()).isEqualTo(200);
        run = resumed.json();
        for (int i = 0; i < 300 && !"DONE".equals(run.get("state").asString()); i++) { // FAILED until the runner takes it up
            sleep(100);
            run = ba.get("/api/analysis/" + runId).json();
        }
        assertThat(run.get("state").asString()).isEqualTo("DONE");
        assertThat(jdbc.sql("select count(*) from doc_named_version where item_id = ?").param(s1).query(Integer.class).single())
                .as("the document holds the run's analysis already").isZero();
        JsonNode left = proposals("SCREEN", s1);
        assertThat(left == null ? null : left.get("document")).isNull();
        // and it is still the import's: the next analysis replaces it in place
        Map<String, Object> s3 = new LinkedHashMap<>(better.get(0));
        s3.put("document", document("사용자 조회 3차", pgm));
        better.set(0, s3);
        upload(ba, file(better));
        assertThat(jdbc.sql("select text from doc where item_id = ?").param(s1).query(String.class).single()).contains("사용자 조회 3차");
        assertThat(jdbc.sql("select count(*) from doc_named_version where item_id = ?").param(s1).query(Integer.class).single()).isZero();
    }

    @Test
    void aPersonsEditNeverFoldsIntoTheImportsRowNorTheImportsIntoAPersons() {
        upload(ba, file(sample("등록합니다.")));
        long s3 = id("SCREEN", k + "-SCR-3");
        // the importer edits the field the import wrote a moment ago: a row of its own
        ba.post("/api/projects/" + p + "/batch", Map.of("edits", List.of(Map.of("itemId", s3, "field", "fields.menu_path", "value", "관리"))));
        int rows = historyRows(s3);
        ba.post("/api/projects/" + p + "/batch", Map.of("edits", List.of(Map.of("itemId", s3, "field", "fields.content", "value", "고침"))));
        assertThat(historyRows(s3)).isEqualTo(rows + 1);
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and field = 'fields.content' and cause is null").param(s3)
                .query(Integer.class).single()).isOne();
    }

    /** The first sheet's rows, each {@code width} texts (a cell not written: ""). */
    private static List<List<String>> sheet(byte[] xlsx, int width) {
        try (var wb = new ReadableWorkbook(new ByteArrayInputStream(xlsx))) {
            List<List<String>> out = new ArrayList<>();
            for (Row r : wb.getFirstSheet().read()) {
                List<String> row = new ArrayList<>();
                for (int i = 0; i < width; i++) row.add(i < r.getCellCount() && r.getCell(i) != null ? r.getCell(i).getText() : "");
                out.add(row);
            }
            return out;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> withField(Map<String, Object> item, String key, Object value) {
        Map<String, Object> copy = new LinkedHashMap<>(item);
        Map<String, Object> fields = new LinkedHashMap<>((Map<String, Object>) item.get("fields"));
        fields.put(key, value);
        copy.put("fields", fields);
        return copy;
    }
}
