package req.baseline;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.FieldEdit;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** 무엇이 바뀌었나: a list between two points, a 기준선 and now or two 기준선, each row 추가, 삭제 or 변경 with what changed. */
class BaselineChangesTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal admin;
    private TestSession api;
    private long p;

    @BeforeEach
    void project() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        api = admin();
        p = projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "변경 비교", null);
        projects.createBiz(p, "BC", "비교업무");
    }

    private long create(ItemType type, Map<String, Object> values) {
        Map<String, Object> v = new LinkedHashMap<>(values);
        v.put("biz", "비교업무");
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, v)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void edit(long id, String field, Object value) {
        assertThat(items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(id, field, value)), List.of(), List.of(), List.of())).rejected())
                .isEmpty();
    }

    private void delete(long id) {
        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(id), List.of(), List.of()));
    }

    private void document(long item, String text, long seq) {
        jdbc.sql("insert into doc (item_id) values (?) on conflict do nothing").param(item).update();
        jdbc.sql("insert into doc_update (item_id, seq, data, user_id, at) values (?, ?, ?, ?, now())").param(item).param(seq).param(new byte[] {0})
                .param(admin.id()).update();
        jdbc.sql("update doc set readable = ?::jsonb, drawing = '[]'::jsonb, readable_seq = ? where item_id = ?")
                .param("{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"" + text + "\"}]}]}")
                .param(seq).param(item).update();
    }

    private long take(String name) {
        TestResponse r = api.post("/api/projects/" + p + "/baselines", Map.of("name", name));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json().path("id").asLong();
    }

    private JsonNode changes(String type, Long at, Long against) {
        TestResponse r = api.get("/api/projects/" + p + "/baselines/changes?type=" + type + (at == null ? "" : "&at=" + at)
                + (against == null ? "" : "&against=" + against));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    private static Map<Long, JsonNode> rows(JsonNode changes) {
        Map<Long, JsonNode> out = new LinkedHashMap<>();
        changes.path("rows").forEach(r -> out.put(r.path("id").asLong(), r));
        return out;
    }

    private static List<String> cells(JsonNode row) {
        return row.path("cells").valueStream().map(JsonNode::asString).toList();
    }

    private static List<Long> others(JsonNode changes) {
        return changes.path("others").valueStream().map(i -> i.path("id").asLong()).toList();
    }

    @Test
    void theListNowAgainstABaselineMarksEachRowAndBringsTheRowsOnlyTheBaselineHas() {
        long same = create(ItemType.SCREEN, Map.of("name", "그대로"));
        long renamed = create(ItemType.SCREEN, Map.of("name", "바뀌기 전"));
        long removed = create(ItemType.SCREEN, Map.of("name", "지워질 화면"));
        long written = create(ItemType.SCREEN, Map.of("name", "문서만 바뀐 화면"));
        document(written, "첫 판", 1);
        long b = take("현행 확정 기준선");
        edit(renamed, "name", "바뀐 뒤");
        edit(renamed, "fields.menu_path", "주문 > 등록");
        delete(removed);
        long added = create(ItemType.SCREEN, Map.of("name", "새 화면"));
        document(written, "둘째 판", 2);

        JsonNode now = changes("SCREEN", null, b);
        assertThat(now.path("older").path("id").asLong()).isEqualTo(b);
        assertThat(now.path("newer").isNull()).isTrue();
        Map<Long, JsonNode> rows = rows(now);
        assertThat(rows.keySet()).containsExactlyInAnyOrder(renamed, removed, written, added);
        assertThat(rows).doesNotContainKey(same);
        assertThat(rows.get(renamed).path("mark").asString()).isEqualTo("CHANGED");
        assertThat(cells(rows.get(renamed))).containsExactly("name", "fields.menu_path");
        assertThat(rows.get(renamed).path("document").asBoolean()).isFalse();
        assertThat(rows.get(written).path("mark").asString()).isEqualTo("CHANGED");
        assertThat(cells(rows.get(written))).isEmpty();
        assertThat(rows.get(written).path("document").asBoolean()).isTrue();
        assertThat(rows.get(written).path("drawing").asBoolean()).isFalse();
        assertThat(rows.get(removed).path("mark").asString()).isEqualTo("REMOVED");
        assertThat(rows.get(added).path("mark").asString()).isEqualTo("ADDED");
        assertThat(others(now)).containsExactly(removed);
        assertThat(now.path("others").get(0).path("name").asString()).isEqualTo("지워질 화면");

        JsonNode atBaseline = changes("SCREEN", b, null);
        assertThat(rows(atBaseline).keySet()).containsExactlyInAnyOrder(renamed, removed, written, added);
        assertThat(rows(atBaseline).get(added).path("mark").asString()).isEqualTo("ADDED");
        assertThat(others(atBaseline)).containsExactly(added);
        assertThat(atBaseline.path("others").get(0).path("name").asString()).isEqualTo("새 화면");
    }

    @Test
    void twoBaselinesCompareInTheOrderTheyWereTakenWhicheverTheListIsOpenedAt() {
        long renamed = create(ItemType.SCREEN, Map.of("name", "첫 이름"));
        long removed = create(ItemType.SCREEN, Map.of("name", "곧 지울 화면"));
        long first = take("현행 확정 기준선");
        edit(renamed, "name", "둘째 이름");
        delete(removed);
        long added = create(ItemType.SCREEN, Map.of("name", "설계 때 생긴 화면"));
        long second = take("설계 확정 기준선");
        edit(renamed, "name", "셋째 이름");

        JsonNode atSecond = changes("SCREEN", second, first);
        assertThat(atSecond.path("older").path("id").asLong()).isEqualTo(first);
        assertThat(atSecond.path("newer").path("id").asLong()).isEqualTo(second);
        Map<Long, JsonNode> rows = rows(atSecond);
        assertThat(rows.keySet()).containsExactlyInAnyOrder(renamed, removed, added);
        assertThat(rows.get(removed).path("mark").asString()).isEqualTo("REMOVED");
        assertThat(rows.get(added).path("mark").asString()).isEqualTo("ADDED");
        assertThat(others(atSecond)).containsExactly(removed);

        JsonNode atFirst = changes("SCREEN", first, second);
        assertThat(rows(atFirst).get(added).path("mark").asString()).isEqualTo("ADDED");
        assertThat(others(atFirst)).containsExactly(added);
        assertThat(changes("SCREEN", second, null).path("rows").size()).isEqualTo(1);
    }

    @Test
    void aRichTextOnlyRestyledIsNoChangeAndBadPointsAreRefused() {
        long req = create(ItemType.BIZ_REQ, Map.of("name", "한도", "fields.content", rich(Map.of("type", "text", "text", "한도를 올린다"))));
        long b = take("현행 확정 기준선");
        edit(req, "fields.content", rich(Map.of("type", "text", "text", "한도를 올린다", "marks", List.of(Map.of("type", "bold")))));

        assertThat(changes("BIZ_REQ", null, b).path("rows").size()).isZero();

        assertThat(api.get("/api/projects/" + p + "/baselines/changes?type=SCREEN").status()).isEqualTo(400);
        assertThat(api.get("/api/projects/" + p + "/baselines/changes?type=SCREEN&at=" + b + "&against=" + b).status()).isEqualTo(400);
        long other = projects.createProject("C" + UUID.randomUUID().toString().substring(0, 8), "다른", null);
        long foreign = api.post("/api/projects/" + other + "/baselines", Map.of("name", "남의 기준선")).json().path("id").asLong();
        assertThat(api.get("/api/projects/" + p + "/baselines/changes?type=SCREEN&against=" + foreign).status()).isEqualTo(404);
    }

    private static Map<String, Object> rich(Map<String, Object> inline) {
        Map<String, Object> paragraph = new LinkedHashMap<>();
        paragraph.put("type", "paragraph");
        paragraph.put("content", List.of(inline));
        return Map.of("doc", Map.of("type", "doc", "content", List.of(paragraph)));
    }
}
