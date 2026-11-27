package req.baseline;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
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

/**
 * A 기준선 of the 업무 picked (F47): each team freezes its own 업무 on its own day. It keeps those 업무's items, their child
 * rows, every link with an end among them (F1: the other end by its code, type and name then) and their documents, and its
 * 현황 record holds only their numbers. Compared with it, a row of an 업무 it left out is 기준선 밖, never 추가 or 삭제.
 */
class BaselineScopeTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;
    @Autowired LinkService links;

    private UserPrincipal admin;
    private TestSession api;
    private long p;
    private long a;
    private long b;
    private long screenA;
    private long screenB;
    private long reqA;

    /** 업무 가: screen a1 with an IO row, BA 요구사항 r1 naming a1 and b1. 업무 나: screen b1 with a document. */
    @BeforeEach
    void project() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        api = admin();
        p = projects.createProject("K" + UUID.randomUUID().toString().substring(0, 8), "업무별 기준선", null);
        a = projects.createBiz(p, "KA", "업무 가").id();
        b = projects.createBiz(p, "KB", "업무 나").id();
        screenA = create(ItemType.SCREEN, "업무 가", "a1");
        child(ItemType.SCREEN_IO, screenA, "a1 io");
        screenB = create(ItemType.SCREEN, "업무 나", "b1");
        reqA = create(ItemType.BA_REQ, "업무 가", "r1");
        links.add(admin, LinkType.REQ_ITEM, reqA, screenA, Map.of());
        links.add(admin, LinkType.REQ_ITEM, reqA, screenB, Map.of());
        document(screenB, "b1 문서");
    }

    private long create(ItemType type, String biz, String name) {
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, null, null, Map.of("name", name, "biz", biz))), List.of(), List.of(),
                List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().getFirst();
    }

    private void child(ItemType type, long parent, String name) {
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, parent, null, Map.of("name", name))), List.of(), List.of(), List.of(),
                List.of()));
        assertThat(r.rejected()).isEmpty();
    }

    private void document(long item, String text) {
        jdbc.sql("insert into doc (item_id) values (?) on conflict do nothing").param(item).update();
        jdbc.sql("insert into doc_update (item_id, seq, data, user_id, at) values (?, 1, ?, ?, now())").param(item).param(new byte[] {0})
                .param(admin.id()).update();
        jdbc.sql("update doc set readable = ?::jsonb, drawing = '[]'::jsonb, readable_seq = 1 where item_id = ?")
                .param("{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"" + text + "\"}]}]}")
                .param(item).update();
    }

    private JsonNode take(String name, List<Long> biz) {
        Map<String, Object> body = new LinkedHashMap<>(Map.of("name", name));
        if (biz != null) body.put("bizIds", biz);
        TestResponse r = api.post("/api/projects/" + p + "/baselines", body);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    private JsonNode get(String path) {
        TestResponse r = api.get(path);
        assertThat(r.status()).as(path + " " + r.json()).isEqualTo(200);
        return r.json();
    }

    private Map<Long, String> marks(String type, Long at, Long against) {
        JsonNode c = get("/api/projects/" + p + "/baselines/changes?type=" + type + (at == null ? "" : "&at=" + at)
                + (against == null ? "" : "&against=" + against));
        Map<Long, String> out = new LinkedHashMap<>();
        c.path("rows").forEach(r -> out.put(r.path("id").asLong(), r.path("mark").asString()));
        return out;
    }

    @Test
    void a기준선OfOne업무KeepsItsItemsChildRowsLinksAndDocumentsOnly_andSaysWhichItKeeps() {
        JsonNode one = take("업무 가 현행 확정", List.of(a));
        long id = one.path("id").asLong();
        assertThat(one.path("biz").findValuesAsString("name")).containsExactly("업무 가");
        assertThat(one.path("itemCount").asInt()).as("a1, its IO row and r1").isEqualTo(3);
        assertThat(one.path("linkCount").asInt()).as("r1 → a1, and r1 → b1, which leaves the 업무").isEqualTo(2);
        assertThat(one.path("documentCount").asInt()).isZero();
        assertThat(get("/api/projects/" + p + "/baselines/" + id + "/items?type=SCREEN").path("items").findValuesAsString("name"))
                .containsExactly("a1");

        JsonNode all = take("전체 현행 확정", null);
        assertThat(all.path("biz").isNull()).as("every 업무, as before").isTrue();
        assertThat(all.path("itemCount").asInt()).isEqualTo(4);
        assertThat(all.path("documentCount").asInt()).isEqualTo(1);

        List<String> listed = new ArrayList<>();
        get("/api/projects/" + p + "/baselines").forEach(v -> listed.add(v.path("name").asString() + " " + v.path("biz").findValuesAsString("id")));
        assertThat(listed).containsExactly("전체 현행 확정 []", "업무 가 현행 확정 [" + a + "]");

        JsonNode kept = jsonMapper.readTree(jdbc.sql("select numbers::text from status_record where baseline_id = ?").param(id).query(String.class)
                .single());
        List<Long> counted = new ArrayList<>();
        for (String k : List.of("statuses", "gaps", "documents")) kept.path(k).forEach(c -> counted.add(c.path("bizId").asLong()));
        assertThat(counted).as("its 현황 record holds only 업무 가").isNotEmpty().containsOnly(a);
        JsonNode then = get("/api/projects/" + p + "/status?compare=baseline-" + id).path("then");
        assertThat(then.path("biz").valueStream().map(JsonNode::asLong).toList()).containsExactly(a);
    }

    @Test
    void comparedWithIt_aRowOfAnother업무Is기준선밖_neither추가Nor삭제_andALinkOutOfIts업무ItKeptIsNoChange() {
        long one = take("업무 가 현행 확정", List.of(a)).path("id").asLong();
        long screenA2 = create(ItemType.SCREEN, "업무 가", "a2");
        long screenB2 = create(ItemType.SCREEN, "업무 나", "b2");

        assertThat(marks("SCREEN", null, one)).containsExactlyInAnyOrderEntriesOf(Map.of(screenA2, "ADDED", screenB, "OUTSIDE", screenB2, "OUTSIDE"));
        assertThat(marks("BA_REQ", null, one)).as("r1's link to b1 is kept, and live").isEmpty();
        JsonNode asKept = get("/api/projects/" + p + "/baselines/changes?type=SCREEN&at=" + one);
        assertThat(asKept.path("others").findValuesAsString("name")).as("its list draws no row of 업무 나").containsExactly("a2");

        long all = take("전체 설계 확정", null).path("id").asLong();
        assertThat(marks("SCREEN", all, one)).as("업무 나's rows of the full one are outside the other, not 삭제")
                .containsExactlyInAnyOrderEntriesOf(Map.of(screenA2, "ADDED", screenB, "OUTSIDE", screenB2, "OUTSIDE"));
        assertThat(marks("BA_REQ", all, one)).isEmpty();

        JsonNode diff = get("/api/items/" + screenB + "/baseline-diff?baseline=" + one);
        assertThat(diff.path("state").asString()).isEqualTo("OUTSIDE");
        assertThat(get("/api/items/" + screenA2 + "/baseline-diff?baseline=" + one).path("state").asString()).isEqualTo("ADDED_SINCE");
        assertThat(get("/api/items/" + reqA + "/baseline-diff?baseline=" + one).path("links")).as("r1 → b1 is kept and live").isEmpty();

        TestResponse document = api.get("/api/projects/" + p + "/baselines/" + one + "/documents/" + screenB);
        assertThat(document.status()).isEqualTo(404);
        assertThat(document.json().path("message").asString()).isEqualTo("이 기준선은 이 항목의 업무를 담지 않았습니다.");
    }

    /** F1: a cross-업무 trace stays in the 기준선 of the team that owns either end. */
    @Test
    void aLinkLeavingIts업무IsKept_theFarEndByItsCodeAndNameThen_andOpensTheLiveItemWhileItIsLive() {
        long one = take("업무 가 현행 확정", List.of(a)).path("id").asLong();
        String b1Code = jdbc.sql("select code from item where id = ?").param(screenB).query(String.class).single();
        items.apply(admin, p, new Batch(List.of(), List.of(new FieldEdit(screenB, "name", "b1 새 이름")), List.of(), List.of(), List.of()));

        JsonNode reqs = get("/api/projects/" + p + "/baselines/" + one + "/items?type=BA_REQ");
        List<String> linked = new ArrayList<>();
        reqs.path("links").forEach(l -> linked.add(l.path("fromId").asLong() + "→" + l.path("toId").asLong()));
        assertThat(linked).containsExactlyInAnyOrder(reqA + "→" + screenA, reqA + "→" + screenB);
        JsonNode far = reqs.path("ends").valueStream().filter(e -> e.path("id").asLong() == screenB).findFirst().orElseThrow();
        assertThat(far.path("code").asString() + " " + far.path("name").asString() + " " + far.path("type").asString())
                .as("as it was when the 기준선 was taken").isEqualTo(b1Code + " b1 SCREEN");
        assertThat(reqs.path("outside").valueStream().map(o -> o.path("id").asLong() + " " + o.path("live").asBoolean()).toList())
                .as("b1 is outside the 기준선's 업무, and live").containsExactly(screenB + " true");
        JsonNode screens = get("/api/projects/" + p + "/baselines/" + one + "/items?type=SCREEN");
        assertThat(screens.path("items").findValuesAsString("name")).as("b1 is no row of the 기준선").containsExactly("a1");

        long link = jdbc.sql("select id from link where from_id = ? and to_id = ?").param(reqA).param(screenB).query(Long.class).single();
        links.remove(admin, link);
        assertThat(marks("BA_REQ", null, one)).as("r1 lost a link the 기준선 kept").containsExactlyEntriesOf(Map.of(reqA, "CHANGED"));
        JsonNode lost = get("/api/items/" + reqA + "/baseline-diff?baseline=" + one).path("links");
        assertThat(lost).hasSize(1);
        assertThat(lost.get(0).path("change").asString()).isEqualTo("REMOVED");
        assertThat(lost.get(0).path("other").path("name").asString()).isEqualTo("b1");
        assertThat(lost.get(0).path("outside").asBoolean()).isTrue();
        assertThat(lost.get(0).path("live").asBoolean()).isTrue();

        items.apply(admin, p, new Batch(List.of(), List.of(), List.of(screenB), List.of(), List.of()));
        JsonNode gone = get("/api/projects/" + p + "/baselines/" + one + "/items?type=BA_REQ");
        assertThat(gone.path("outside").valueStream().map(o -> o.path("id").asLong() + " " + o.path("live").asBoolean()).toList())
                .as("b1 is in the 휴지통: a plain chip").containsExactly(screenB + " false");
        assertThat(get("/api/items/" + reqA + "/baseline-diff?baseline=" + one).path("links").get(0).path("live").asBoolean()).isFalse();
    }

    @Test
    void the업무PickedMustBeSomeOfTheProjects() {
        TestResponse none = api.post("/api/projects/" + p + "/baselines", Map.of("name", "빈 기준선", "bizIds", List.of()));
        assertThat(none.status()).isEqualTo(400);
        assertThat(none.json().path("message").asString()).isEqualTo("기준선에 담을 업무를 하나 이상 고르세요.");
        long other = projects.createBiz(projects.createProject("K" + UUID.randomUUID().toString().substring(0, 8), "다른", null), "KO", "다른 업무").id();
        TestResponse elsewhere = api.post("/api/projects/" + p + "/baselines", Map.of("name", "남의 업무", "bizIds", List.of(a, other)));
        assertThat(elsewhere.status()).isEqualTo(400);
        assertThat(elsewhere.json().path("message").asString()).isEqualTo("이 프로젝트의 업무를 고르세요.");
        assertThat(get("/api/projects/" + p + "/baselines")).isEmpty();
    }
}
