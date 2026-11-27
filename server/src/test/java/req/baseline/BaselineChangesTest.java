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
import req.link.LinkService;
import req.meta.ItemType;
import req.meta.LinkType;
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
    @Autowired LinkService links;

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

    private long child(ItemType type, long parent, Map<String, Object> values) {
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private long link(LinkType type, long from, long to) {
        return links.add(admin, type, from, to, Map.of()).id();
    }

    private JsonNode diff(long item, long baseline) {
        TestResponse r = api.get("/api/items/" + item + "/baseline-diff?baseline=" + baseline);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    private static Map<Long, JsonNode> byId(JsonNode list) {
        Map<Long, JsonNode> out = new LinkedHashMap<>();
        list.forEach(r -> out.put(r.path("id").asLong(), r));
        return out;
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

    @Test
    void aChildRowChangedAddedOrRemovedMarksItsParentChangedAndItsComparisonNamesTheChildAndItsCells() {
        long table = create(ItemType.TABLE, Map.of("name", "주문"));
        long same = create(ItemType.TABLE, Map.of("name", "그대로인 테이블"));
        long gone = create(ItemType.TABLE, Map.of("name", "지울 테이블"));
        long typed = child(ItemType.TABLE_COLUMN, table, Map.of("name", "주문번호", "fields.data_type", "CHAR(10)"));
        long dropped = child(ItemType.TABLE_COLUMN, table, Map.of("name", "비고", "fields.data_type", "VARCHAR(100)"));
        long restyled = child(ItemType.TABLE_COLUMN, table, Map.of("name", "상태", "fields.data_type", "CHAR(1)"));
        child(ItemType.TABLE_COLUMN, same, Map.of("name", "코드", "fields.data_type", "CHAR(2)"));
        child(ItemType.TABLE_COLUMN, gone, Map.of("name", "값", "fields.data_type", "CHAR(2)"));
        long b = take("현행 확정 기준선");
        edit(typed, "fields.data_type", "CHAR(12)");
        delete(dropped);
        long added = child(ItemType.TABLE_COLUMN, table, Map.of("name", "주문일자", "fields.data_type", "DATE"));
        edit(restyled, "fields.data_type", "CHAR(1)");
        delete(gone);

        Map<Long, JsonNode> rows = rows(changes("TABLE", null, b));
        assertThat(rows.keySet()).containsExactlyInAnyOrder(table, gone);
        assertThat(rows.get(table).path("mark").asString()).isEqualTo("CHANGED");
        assertThat(cells(rows.get(table))).isEmpty();
        assertThat(rows.get(table).path("children").asInt()).isEqualTo(3);
        assertThat(rows.get(gone).path("mark").asString()).isEqualTo("REMOVED");
        assertThat(rows.get(gone).path("children").asInt()).isZero();

        JsonNode d = diff(table, b);
        assertThat(d.path("state").asString()).isEqualTo("CHANGED");
        assertThat(d.path("changed").size()).isZero();
        assertThat(d.path("childTemplate").path("type").asString()).isEqualTo("TABLE_COLUMN");
        Map<Long, JsonNode> children = byId(d.path("children"));
        assertThat(children.keySet()).containsExactly(typed, dropped, added);
        assertThat(children.get(typed).path("change").asString()).isEqualTo("CHANGED");
        assertThat(cells(children.get(typed))).containsExactly("fields.data_type");
        assertThat(children.get(typed).path("before").path("fields").path("data_type").asString()).isEqualTo("CHAR(10)");
        assertThat(children.get(typed).path("after").path("fields").path("data_type").asString()).isEqualTo("CHAR(12)");
        assertThat(children.get(dropped).path("change").asString()).isEqualTo("REMOVED");
        assertThat(children.get(dropped).path("before").path("name").asString()).isEqualTo("비고");
        assertThat(children.get(dropped).path("after").isNull()).isTrue();
        assertThat(children.get(added).path("change").asString()).isEqualTo("ADDED");
        assertThat(children.get(added).path("after").path("name").asString()).isEqualTo("주문일자");

        assertThat(diff(same, b).path("state").asString()).isEqualTo("SAME");
        assertThat(diff(same, b).path("children").size()).isZero();
    }

    @Test
    void aLinkAddedOrRemovedSinceMarksItsEndsChangedAndTheComparisonListsIt() {
        long table = create(ItemType.TABLE, Map.of("name", "고객"));
        long reader = create(ItemType.PROGRAM, Map.of("name", "고객 조회"));
        long writer = create(ItemType.PROGRAM, Map.of("name", "고객 등록"));
        long later = create(ItemType.PROGRAM, Map.of("name", "고객 변경"));
        long dropped = create(ItemType.PROGRAM, Map.of("name", "고객 삭제"));
        link(LinkType.USES, reader, table);
        long cut = link(LinkType.USES, writer, table);
        link(LinkType.USES, dropped, table);
        long b = take("현행 확정 기준선");
        links.remove(admin, cut);
        long made = link(LinkType.USES, later, table);
        delete(dropped);
        long fresh = create(ItemType.PROGRAM, Map.of("name", "새 프로그램"));
        link(LinkType.USES, fresh, table);

        Map<Long, JsonNode> tables = rows(changes("TABLE", null, b));
        assertThat(tables.keySet()).containsExactly(table);
        assertThat(tables.get(table).path("mark").asString()).isEqualTo("CHANGED");
        assertThat(cells(tables.get(table))).isEmpty();
        assertThat(tables.get(table).path("links").asInt()).isEqualTo(4);
        Map<Long, JsonNode> programs = rows(changes("PROGRAM", null, b));
        assertThat(programs.keySet()).containsExactlyInAnyOrder(writer, later, dropped, fresh);
        assertThat(programs.get(writer).path("links").asInt()).isEqualTo(1);
        assertThat(programs.get(later).path("links").asInt()).isEqualTo(1);
        assertThat(programs.get(dropped).path("mark").asString()).isEqualTo("REMOVED");
        assertThat(programs.get(fresh).path("mark").asString()).isEqualTo("ADDED");

        JsonNode d = diff(table, b);
        assertThat(d.path("state").asString()).isEqualTo("CHANGED");
        Map<Long, JsonNode> changed = byId(d.path("links"));
        assertThat(changed).hasSize(4);
        assertThat(changed.get(cut).path("change").asString()).isEqualTo("REMOVED");
        assertThat(changed.get(cut).path("type").asString()).isEqualTo("USES");
        assertThat(changed.get(cut).path("outgoing").asBoolean()).isFalse();
        assertThat(changed.get(cut).path("other").path("id").asLong()).isEqualTo(writer);
        assertThat(changed.get(cut).path("other").path("name").asString()).isEqualTo("고객 등록");
        assertThat(changed.get(made).path("change").asString()).isEqualTo("ADDED");
        assertThat(changed.get(made).path("other").path("name").asString()).isEqualTo("고객 변경");
        assertThat(changed.values().stream().filter(l -> l.path("other").path("id").asLong() == dropped).findFirst().orElseThrow()
                .path("change").asString()).isEqualTo("REMOVED");

        JsonNode w = diff(writer, b);
        assertThat(w.path("state").asString()).isEqualTo("CHANGED");
        assertThat(w.path("links").get(0).path("outgoing").asBoolean()).isTrue();
        assertThat(w.path("links").get(0).path("other").path("id").asLong()).isEqualTo(table);
        assertThat(diff(reader, b).path("state").asString()).isEqualTo("SAME");
    }

    private static Map<String, Object> rich(Map<String, Object> inline) {
        Map<String, Object> paragraph = new LinkedHashMap<>();
        paragraph.put("type", "paragraph");
        paragraph.put("content", List.of(inline));
        return Map.of("doc", Map.of("type", "doc", "content", List.of(paragraph)));
    }
}
