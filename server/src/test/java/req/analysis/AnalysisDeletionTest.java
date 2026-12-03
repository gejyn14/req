package req.analysis;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.change.ChangeReactor;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * The user's ruling of 2026-11-28: a 현행 분석 run again shows what the newer file no longer has (an item, a child row, a
 * link) as a 삭제 제안 the BA decides. Only what an earlier run made is proposed, never what a person made. Accepting it
 * is a person's delete; rejecting it sticks until the analysis has it again and then drops it again.
 */
class AnalysisDeletionTest extends IntegrationTest {

    @Autowired ChangeReactor reactor;

    long p;
    String biz;
    String k;
    TestSession ba;

    @BeforeEach
    void setUp() {
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        k = UUID.randomUUID().toString().substring(0, 6).toUpperCase();
        biz = "AD" + k;
        ba = user(Role.BA, biz);
    }

    @Test
    void aRerunWithoutATableProposesItsDeletionWithWhatItIsLinkedTo() {
        assertThat(upload(file("2026-12-01", table("T1", "C1"), table("T2", "C1"), program("P1", "T1", "T2"))).get("state").asString()).isEqualTo("DONE");
        long t2 = id("TABLE", code("T2"));

        JsonNode run = upload(file("2026-12-02", table("T1", "C1"), program("P1", "T1", "T2")));

        assertThat(run.get("state").asString()).isEqualTo("DONE");
        assertThat(run.get("summary").get("deletions").asInt()).isOne();
        assertThat(proposals("TABLE", t2).get("delete").get("run").asString()).isEqualTo("현행 분석 2026-12-02");
        assertThat(live(t2)).as("nothing is removed before the BA decides").isTrue();
        long column = jdbc.sql("select id from item where parent_id = ?").param(t2).query(Long.class).single();
        assertThat(proposals("TABLE_COLUMN", column)).as("its rows go with it").isNull();
        JsonNode mark = ba.get("/api/items/" + t2 + "/analysis").json();
        assertThat(mark.get("proposals").has("delete")).isTrue();
        assertThat(mark.get("linked").get(0).get("what").asString()).isEqualTo("사용처");
        assertThat(mark.get("linked").get(0).get("code").asString()).isEqualTo(code("P1"));
    }

    @Test
    void anItemAPersonMadeIsNeverProposed() {
        long hand = create("TABLE", code("T8"));
        long written = create("TABLE", code("T9"));
        upload(file("2026-12-01", table("T1", "C1"), table("T9", "C1")));
        assertThat(jdbc.sql("select count(*) from analysis_item where item_id = ?").param(written).query(Integer.class).single())
                .as("the import wrote into the person's 테이블").isOne();

        JsonNode run = upload(file("2026-12-02", table("T1", "C1")));

        assertThat(run.get("summary").get("deletions").asInt()).isZero();
        assertThat(proposals("TABLE", hand)).isNull();
        assertThat(proposals("TABLE", written).has("delete")).as("its name proposal of the first run stays; no 삭제 제안").isFalse();
        assertThat(proposals("TABLE", written).has("name")).isTrue();
    }

    @Test
    void acceptingMovesItTo휴지통AsAPersonsDeleteDoes() {
        upload(file("2026-12-01", table("T1", "C1"), table("T2", "C1")));
        long t2 = id("TABLE", code("T2"));
        TestSession dev = user(Role.DEV, biz);
        long devId = dev.get("/api/auth/me").json().path("id").asLong();
        jdbc.sql("update item set owner_ids = array_remove(array[?::bigint], null) where id = ?").param(devId).param(t2).update();
        upload(file("2026-12-02", table("T1", "C1")));
        reactor.drainNow();

        assertThat(ba.post("/api/items/" + t2 + "/analysis/apply", Map.of("field", "delete")).status()).isEqualTo(200);
        reactor.drainNow();

        assertThat(live(t2)).isFalse();
        assertThat(jdbc.sql("select cause from item_history where item_id = ? and op = 'DELETE'").param(t2).query(String.class).single())
                .startsWith("PROPOSAL:");
        assertThat(jdbc.sql("select count(*) from notification where user_id = ? and item_id = ? and kind = 'CHANGE' and detail ->> 'deleted' = 'true'")
                .param(devId).param(t2).query(Integer.class).single()).as("its 담당 is told, as of a person's delete").isOne();
        assertThat(ba.get("/api/projects/" + p + "/items?type=TABLE&deleted=true").json().toString()).contains(code("T2"));

        assertThat(ba.post("/api/projects/" + p + "/batch", Map.of("restores", List.of(t2))).status()).isEqualTo(200);
        upload(file("2026-12-03", table("T1", "C1")));
        assertThat(proposals("TABLE", t2)).as("restored, it stays: the BA decided").isNull();
    }

    @Test
    void aRejectedDeletionSticksUntilTheItemComesBackAndGoesAgain() {
        upload(file("2026-12-01", table("T1", "C1"), table("T2", "C1")));
        long t2 = id("TABLE", code("T2"));
        upload(file("2026-12-02", table("T1", "C1")));
        assertThat(proposals("TABLE", t2).has("delete")).isTrue();

        assertThat(ba.post("/api/items/" + t2 + "/analysis/dismiss", Map.of("field", "delete")).status()).isEqualTo(200);
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and op = 'EVENT' and field = 'proposal'").param(t2).query(Integer.class)
                .single()).isOne();

        JsonNode third = upload(file("2026-12-03", table("T1", "C1", "C2")));
        assertThat(third.get("summary").get("deletions").asInt()).isZero();
        assertThat(proposals("TABLE", t2)).isNull();
        assertThat(live(t2)).isTrue();

        upload(file("2026-12-04", table("T1", "C1", "C2"), table("T2", "C1")));
        assertThat(proposals("TABLE", t2)).isNull();
        upload(file("2026-12-05", table("T1", "C1", "C2")));
        assertThat(proposals("TABLE", t2).has("delete")).as("back, then gone again").isTrue();
    }

    @Test
    void aMissingRowAndAMissingLinkAreProposedAndAcceptedThroughTheirOwnPaths() {
        upload(file("2026-12-01", table("T1", "C1", "C2"), table("T2", "C1"), program("P1", "T1", "T2")));
        long t1 = id("TABLE", code("T1"));
        long p1 = id("PROGRAM", code("P1"));
        long c2 = jdbc.sql("select id from item where parent_id = ? and code = 'C2'").param(t1).query(Long.class).single();

        JsonNode run = upload(file("2026-12-02", table("T1", "C1"), table("T2", "C1"), program("P1", "T1")));

        assertThat(run.get("summary").get("deletions").asInt()).isEqualTo(2);
        assertThat(proposals("TABLE_COLUMN", c2).has("delete")).isTrue();
        assertThat(texts(proposals("PROGRAM", p1).get("delete:link:USES:out"))).containsExactly(code("T2"));
        assertThat(uses(p1)).as("nothing is removed before the BA decides").containsExactly(code("T1"), code("T2"));

        assertThat(ba.post("/api/items/" + c2 + "/analysis/apply", Map.of("field", "delete")).status()).isEqualTo(200);
        assertThat(live(c2)).isFalse();
        assertThat(ba.post("/api/items/" + p1 + "/analysis/apply", Map.of("field", "delete:link:USES:out")).status()).isEqualTo(200);
        assertThat(uses(p1)).containsExactly(code("T1"));
        assertThat(proposals("PROGRAM", p1)).isNull();

        JsonNode again = upload(file("2026-12-03", table("T1", "C1"), table("T2", "C1"), program("P1", "T1", "T3"), table("T3", "C1")));
        assertThat(again.get("summary").get("deletions").asInt()).isZero();
        assertThat(uses(p1)).as("still the import's: the new 테이블 is added in place").containsExactly(code("T1"), code("T3"));
    }

    @Test
    void aLinkAPersonMadeIsNeverProposed() {
        upload(file("2026-12-01", table("T1", "C1"), table("T2", "C1"), table("T3", "C1"), program("P1", "T1")));
        long p1 = id("PROGRAM", code("P1"));
        TestResponse cell = ba.post("/api/projects/" + p + "/link-cells",
                Map.of("cells", List.of(Map.of("itemId", p1, "column", "link:USES:out", "text", code("T1") + ", " + code("T2")))));
        assertThat(cell.status()).isEqualTo(200);

        upload(file("2026-12-02", table("T1", "C1"), table("T2", "C1"), table("T3", "C1"), program("P1", "T3")));

        JsonNode proposed = proposals("PROGRAM", p1);
        assertThat(texts(proposed.get("delete:link:USES:out"))).containsExactly(code("T1"));
        assertThat(texts(proposed.get("link:USES:out"))).as("the new one is proposed beside the person's, which stays")
                .containsExactly(code("T1"), code("T2"), code("T3"));
        assertThat(uses(p1)).containsExactly(code("T1"), code("T2"));
    }

    @Test
    void severalDeletionsAreAcceptedAtOnceSayingHowManyLinksGoWithThem() {
        upload(file("2026-12-01", table("T1", "C1"), table("T2", "C1"), table("T3", "C1"), program("P1", "T1", "T2", "T3"), program("P2", "T2")));
        long t2 = id("TABLE", code("T2"));
        long t3 = id("TABLE", code("T3"));
        long t1 = id("TABLE", code("T1"));
        upload(file("2026-12-02", table("T1", "C1"), program("P1", "T1", "T2", "T3"), program("P2", "T2")));

        JsonNode preview = ba.post("/api/projects/" + p + "/analysis/deletions/preview", Map.of("ids", List.of(t1, t2, t3))).json();
        assertThat(preview.get("items").asInt()).as("only those with a 삭제 제안").isEqualTo(2);
        assertThat(preview.get("links").asInt()).isEqualTo(3);
        TestSession dev = user(Role.DEV, biz);
        assertThat(dev.post("/api/projects/" + p + "/analysis/deletions", Map.of("ids", List.of(t2, t3))).status()).isEqualTo(403);

        JsonNode done = ba.post("/api/projects/" + p + "/analysis/deletions", Map.of("ids", List.of(t1, t2, t3))).json();

        assertThat(done.get("deleted").asInt()).isEqualTo(2);
        assertThat(done.get("links").asInt()).isEqualTo(3);
        assertThat(live(t2)).isFalse();
        assertThat(live(t3)).isFalse();
        assertThat(live(t1)).isTrue();
    }

    @Test
    void aRunStoppedInItsDeletionsResumesAndProposesEachOnce() {
        upload(file("2026-12-01", table("T1", "C1"), table("T2", "C1"), table("T3", "C1")));
        long t3 = id("TABLE", code("T3"));
        String fn = "r2_stop_" + k.toLowerCase();
        jdbc.sql("create function " + fn + "() returns trigger language plpgsql as $$ begin raise exception 'stopped'; end $$").update();
        jdbc.sql("create trigger " + fn + " before update on analysis_item for each row when (new.item_id = " + t3
                + " and new.proposals -> 'delete' is not null) execute function " + fn + "()").update();
        JsonNode run;
        try {
            run = upload(file("2026-12-02", table("T1", "C1")));
        } finally {
            jdbc.sql("drop trigger " + fn + " on analysis_item").update();
            jdbc.sql("drop function " + fn + "()").update();
        }
        assertThat(run.get("state").asString()).isEqualTo("FAILED");

        long runId = run.get("id").asLong();
        assertThat(ba.post("/api/analysis/" + runId + "/resume", Map.of()).status()).isEqualTo(200);
        for (int i = 0; i < 300 && !"DONE".equals(run.get("state").asString()); i++) {
            sleep(100);
            run = ba.get("/api/analysis/" + runId).json();
        }
        assertThat(run.get("state").asString()).isEqualTo("DONE");
        assertThat(run.get("summary").get("deletions").asInt()).isEqualTo(2);
        assertThat(proposals("TABLE", t3).has("delete")).isTrue();
        assertThat(proposals("TABLE", id("TABLE", code("T2"))).has("delete")).isTrue();
    }

    // ---- the file

    private String code(String name) {
        return k + "-" + name;
    }

    @SafeVarargs
    private Map<String, Object> file(String analyzedAt, Map<String, Object>... items) {
        Map<String, Object> f = new LinkedHashMap<>();
        f.put("fileName", "wings.json");
        f.put("format", "req-analysis/1");
        f.put("analyzedAt", analyzedAt);
        f.put("items", Arrays.asList(items));
        return f;
    }

    private Map<String, Object> table(String name, String... columns) {
        Map<String, Object> it = new LinkedHashMap<>();
        it.put("file", "tables.json");
        it.put("type", "테이블");
        it.put("biz", biz);
        it.put("code", code(name));
        it.put("name", "테이블 " + name);
        it.put("fields", Map.of("description", name + " 테이블입니다."));
        List<Map<String, Object>> children = new ArrayList<>();
        for (String c : columns) children.add(Map.of("code", c, "name", "컬럼 " + c, "fields", Map.of("data_type", "VARCHAR2")));
        it.put("children", children);
        return it;
    }

    private Map<String, Object> program(String name, String... uses) {
        Map<String, Object> it = new LinkedHashMap<>();
        it.put("file", "programs.json");
        it.put("type", "프로그램");
        it.put("biz", biz);
        it.put("code", code(name));
        it.put("name", "프로그램 " + name);
        it.put("fields", Map.of("program_type", "온라인", "description", "조회합니다."));
        it.put("links", Map.of("사용", Arrays.stream(uses).map(this::code).toList()));
        return it;
    }

    private JsonNode upload(Map<String, Object> f) {
        TestResponse r = ba.post("/api/projects/" + p + "/analysis", f);
        assertThat(r.status()).as(r.json() == null ? "" : r.json().toString()).isEqualTo(200);
        JsonNode run = r.json();
        long id = run.get("id").asLong();
        for (int i = 0; i < 300 && !Set.of("DONE", "FAILED", "INVALID").contains(run.get("state").asString()); i++) {
            sleep(100);
            run = ba.get("/api/analysis/" + id).json();
        }
        assertThat(run.get("state").asString()).as(run.toString()).isNotEqualTo("INVALID");
        return run;
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private long create(String type, String code) {
        TestResponse r = ba.post("/api/projects/" + p + "/batch",
                Map.of("creates", List.of(Map.of("type", type, "values", Map.of("code", code, "name", "사람이 만든 " + code, "biz", biz)))));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json().get("createdIds").get(0).asLong();
    }

    private long id(String type, String code) {
        return jdbc.sql("select id from item where project_id = ? and item_type = ? and code = ? and deleted_at is null").param(p).param(type)
                .param(code).query(Long.class).single();
    }

    private boolean live(long id) {
        return jdbc.sql("select deleted_at is null from item where id = ?").param(id).query(Boolean.class).single();
    }

    private List<String> uses(long program) {
        return jdbc.sql("""
                select t.code from link l join item t on t.id = l.to_id
                where l.from_id = ? and l.link_type = 'USES' and t.deleted_at is null order by t.code""").param(program).query(String.class).list();
    }

    private JsonNode proposals(String type, long itemId) {
        return admin().get("/api/projects/" + p + "/items?type=" + type).json().get("analysis").get("proposals").get(String.valueOf(itemId));
    }

    private static List<String> texts(JsonNode array) {
        List<String> out = new ArrayList<>();
        if (array != null) array.forEach(n -> out.add(n.asString()));
        return out;
    }
}
