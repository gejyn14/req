package req.matrix;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import req.auth.Role;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.IntegrationTest;
import tools.jackson.databind.JsonNode;

/**
 * The 누락 점검's bulk actions over HTTP: 요구사항에 연결 and 해당 없음, as a BA of the items' 업무 uses them, read back
 * through the 추적표, the 현황 and each item's 이력.
 */
class GapActionsTest extends IntegrationTest {

    private long p;
    private long biz;
    private long otherBiz;
    private TestSession ba;
    private TestSession otherBa;
    private String run;

    @BeforeEach
    void setUp() {
        run = UUID.randomUUID().toString().replace("-", "").substring(0, 6).toUpperCase();
        ba = user(Role.BA, "K" + run);
        otherBa = user(Role.BA, "J" + run);
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        biz = bizId("K" + run);
        otherBiz = bizId("J" + run);
    }

    private long bizId(String code) {
        return jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(code).query(Long.class).single();
    }

    private long create(TestSession s, String type, Long parent, String code, long bizId) {
        Map<String, Object> values = new HashMap<>(Map.of("code", code + "-" + run, "name", code + " 이름", "biz", bizId, "origin", "NEW"));
        Map<String, Object> create = new HashMap<>(Map.of("type", type, "values", values));
        if (parent != null) create.put("parentId", parent);
        TestResponse r = s.post("/api/projects/" + p + "/batch", Map.of("creates", List.of(create)));
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path("rejected").isEmpty()).as(r.json().toString()).isTrue();
        return r.json().path("createdIds").get(0).asLong();
    }

    private long baReq(String code, long bizId) {
        Map<String, Object> values = Map.of("code", code + "-" + run, "name", code + " 이름", "biz", bizId);
        TestResponse r = admin().post("/api/projects/" + p + "/batch", Map.of("creates", List.of(Map.of("type", "BA_REQ", "values", values))));
        return r.json().path("createdIds").get(0).asLong();
    }

    private TestResponse link(TestSession s, long reqId, List<Long> itemIds) {
        return s.post("/api/projects/" + p + "/gaps/link", Map.of("reqId", reqId, "itemIds", itemIds));
    }

    private long itReq(String code, long bizId) {
        Map<String, Object> values = Map.of("code", code + "-" + run, "name", code + " 이름", "biz", bizId);
        TestResponse r = admin().post("/api/projects/" + p + "/batch", Map.of("creates", List.of(Map.of("type", "IT_REQ", "values", values))));
        return r.json().path("createdIds").get(0).asLong();
    }

    private static List<Long> gapIds(JsonNode m, String gap) {
        for (JsonNode l : m.path("gaps")) {
            if (l.path("gap").asString().equals(gap)) {
                List<Long> out = new ArrayList<>();
                l.path("ids").forEach(n -> out.add(n.asLong()));
                return out;
            }
        }
        throw new AssertionError("no " + gap);
    }

    @Test
    void a신규ItemLinksToAnItRequirement_andAnItRequirementWithNo산출물IsSetAsideAsOneIs() {
        long common = create(ba, "PROGRAM", null, "PGM-C", biz);
        long it = itReq("REQ-IT-K1", biz);
        long bare = itReq("REQ-IT-K2", biz);

        assertThat(link(ba, it, List.of(common)).json().path("linked").asInt()).isEqualTo(1);
        JsonNode m = matrix();
        assertThat(newWithoutReq(m)).doesNotContain(common);
        assertThat(gapIds(m, "IT_WITHOUT_DELIVERABLE")).contains(bare).doesNotContain(it);

        assertThat(setAside(otherBa, List.of(bare), "인프라 구성으로 충족").status()).isEqualTo(403);
        assertThat(setAside(ba, List.of(bare), "인프라 구성으로 충족").status()).isEqualTo(200);
        m = matrix();
        assertThat(gapIds(m, "IT_WITHOUT_DELIVERABLE")).doesNotContain(bare);
        assertThat(notApplicable(m).get(bare).path("gap").asString()).isEqualTo("IT_WITHOUT_DELIVERABLE");
        assertThat(notApplicable(m).get(bare).path("reason").asString()).isEqualTo("인프라 구성으로 충족");
        assertThat(history(bare, "not_applicable")).hasSize(1);

        assertThat(undo(ba, List.of(bare)).status()).isEqualTo(200);
        assertThat(gapIds(matrix(), "IT_WITHOUT_DELIVERABLE")).contains(bare);
    }

    private TestResponse setAside(TestSession s, List<Long> itemIds, String reason) {
        Map<String, Object> body = new HashMap<>();
        body.put("itemIds", itemIds);
        body.put("reason", reason);
        return s.post("/api/projects/" + p + "/not-applicable", body);
    }

    private TestResponse undo(TestSession s, List<Long> itemIds) {
        return s.post("/api/projects/" + p + "/not-applicable/undo", Map.of("itemIds", itemIds));
    }

    private JsonNode matrix() {
        TestResponse r = admin().get("/api/projects/" + p + "/trace-matrix");
        assertThat(r.status()).isEqualTo(200);
        return r.json();
    }

    private static List<Long> newWithoutReq(JsonNode m) {
        for (JsonNode l : m.path("gaps")) {
            if (l.path("gap").asString().equals("NEW_WITHOUT_REQ")) {
                List<Long> out = new ArrayList<>();
                l.path("ids").forEach(n -> out.add(n.asLong()));
                return out;
            }
        }
        throw new AssertionError("no NEW_WITHOUT_REQ");
    }

    private static Map<Long, JsonNode> notApplicable(JsonNode m) {
        Map<Long, JsonNode> out = new HashMap<>();
        m.path("notApplicable").forEach(n -> out.put(n.path("id").asLong(), n));
        return out;
    }

    private List<JsonNode> history(long itemId, String field) {
        List<JsonNode> out = new ArrayList<>();
        admin().get("/api/items/" + itemId + "/history").json().forEach(h -> {
            if (field.equals(h.path("field").asString())) out.add(h);
        });
        return out;
    }

    private long reqItemLinks(long baId) {
        return jdbc.sql("select count(*) from link where link_type = 'REQ_ITEM' and from_id = ?").param(baId).query(Long.class).single();
    }

    @Test
    void oneRequestLinksEveryRowAndAChildRidesOnItsParent() {
        long ba1 = baReq("REQ-B-K1", biz);
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        long s2 = create(ba, "SCREEN", null, "SCR-2", biz);
        long io1 = create(ba, "SCREEN_IO", s2, "IO-1", biz);
        long io2 = create(ba, "SCREEN_IO", s2, "IO-2", biz);
        long t1 = create(ba, "TABLE", null, "TBL-1", biz);
        long col = create(ba, "TABLE_COLUMN", t1, "COL-1", biz);
        assertThat(newWithoutReq(matrix())).contains(s1, s2, io1, io2, t1, col);

        // 테이블 TBL-1 is not in the request, so its 컬럼 is linked itself.
        TestResponse r = link(ba, ba1, List.of(s1, s2, io1, io2, col));
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        assertThat(r.json().path("linked").asInt()).isEqualTo(3);

        List<Long> left = newWithoutReq(matrix());
        assertThat(left).doesNotContain(s1, s2, io1, io2, col).contains(t1);
        assertThat(jdbc.sql("select to_id from link where link_type = 'REQ_ITEM' and from_id = ? order by to_id").param(ba1).query(Long.class).list())
                .containsExactlyInAnyOrder(s1, s2, col);
        assertThat(history(s1, "link.REQ_ITEM")).hasSize(1);
        assertThat(history(ba1, "link.REQ_ITEM")).hasSize(3);
    }

    @Test
    void aRepeatedLinkRequestChangesNothing() {
        long ba1 = baReq("REQ-B-K2", biz);
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        long s2 = create(ba, "SCREEN", null, "SCR-2", biz);
        assertThat(link(ba, ba1, List.of(s1)).json().path("linked").asInt()).isEqualTo(1);

        TestResponse again = link(ba, ba1, List.of(s1, s2));
        assertThat(again.status()).isEqualTo(200);
        assertThat(again.json().path("linked").asInt()).isEqualTo(1);
        TestResponse third = link(ba, ba1, List.of(s1, s2));
        assertThat(third.json().path("linked").asInt()).isZero();
        assertThat(reqItemLinks(ba1)).isEqualTo(2);
        assertThat(history(s1, "link.REQ_ITEM")).hasSize(1);
    }

    @Test
    void linkingNeedsTheRightToEditAnEnd() {
        long ba1 = baReq("REQ-B-K3", biz);
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        TestSession business = user(Role.BUSINESS);
        assertThat(link(business, ba1, List.of(s1)).status()).isEqualTo(403);
        assertThat(link(otherBa, ba1, List.of(s1)).status()).isEqualTo(403);
        assertThat(reqItemLinks(ba1)).isZero();
        assertThat(link(admin(), ba1, List.of(s1)).status()).isEqualTo(200);
    }

    @Test
    void aLinkGoesFromABaRequirementToItemsOfTheProject() {
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        long s2 = create(ba, "SCREEN", null, "SCR-2", biz);
        assertThat(link(ba, s2, List.of(s1)).status()).isEqualTo(400);
        long ba1 = baReq("REQ-B-K4", biz);
        assertThat(link(ba, ba1, List.of()).status()).isEqualTo(400);
        assertThat(link(ba, ba1, List.of(s1, 999_999_999L)).status()).isEqualTo(404);
        assertThat(reqItemLinks(ba1)).isZero();
    }

    @Test
    void notApplicableTakesTheItemOutOfTheGapWithWhoWhenAndWhy() {
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        long s2 = create(ba, "SCREEN", null, "SCR-2", biz);
        long io = create(ba, "SCREEN_IO", s2, "IO-1", biz);

        TestResponse r = setAside(ba, List.of(s1, s2, io), "현행 화면 그대로 씁니다");
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        assertThat(r.json().path("changed").asInt()).isEqualTo(3);

        JsonNode m = matrix();
        assertThat(newWithoutReq(m)).doesNotContain(s1, s2, io);
        Map<Long, JsonNode> na = notApplicable(m);
        assertThat(na).containsKeys(s1, s2, io);
        assertThat(na.get(s1).path("reason").asString()).isEqualTo("현행 화면 그대로 씁니다");
        assertThat(na.get(s1).path("by").asString()).startsWith("이름 ");
        assertThat(na.get(s1).path("at").asString()).isNotEmpty();
        assertThat(m.path("items").has(String.valueOf(io))).isTrue();

        List<JsonNode> h = history(s1, "not_applicable");
        assertThat(h).hasSize(1);
        assertThat(h.get(0).path("op").asString()).isEqualTo("EVENT");
        assertThat(h.get(0).path("oldValue").isNull()).isTrue();
        assertThat(h.get(0).path("newValue").path("reason").asString()).isEqualTo("현행 화면 그대로 씁니다");
    }

    @Test
    void aRepeatedNotApplicableRequestChangesNothingAndANewReasonReplacesTheOld() {
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        setAside(ba, List.of(s1), "기술 컬럼");
        TestResponse again = setAside(ba, List.of(s1), "기술 컬럼");
        assertThat(again.status()).isEqualTo(200);
        assertThat(again.json().path("changed").asInt()).isZero();
        assertThat(history(s1, "not_applicable")).hasSize(1);

        assertThat(setAside(ba, List.of(s1), "공통 화면").json().path("changed").asInt()).isEqualTo(1);
        List<JsonNode> h = history(s1, "not_applicable");
        assertThat(h).hasSize(2);
        assertThat(h.get(1).path("oldValue").path("reason").asString()).isEqualTo("기술 컬럼");
        assertThat(h.get(1).path("newValue").path("reason").asString()).isEqualTo("공통 화면");
        assertThat(notApplicable(matrix()).get(s1).path("reason").asString()).isEqualTo("공통 화면");
    }

    @Test
    void undoPutsTheItemBackInTheGapAndIsLoggedOnce() {
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        setAside(ba, List.of(s1), "기술 컬럼");

        TestResponse r = undo(ba, List.of(s1));
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path("changed").asInt()).isEqualTo(1);
        assertThat(undo(ba, List.of(s1)).json().path("changed").asInt()).isZero();

        JsonNode m = matrix();
        assertThat(newWithoutReq(m)).contains(s1);
        assertThat(notApplicable(m)).doesNotContainKey(s1);
        List<JsonNode> h = history(s1, "not_applicable");
        assertThat(h).hasSize(2);
        assertThat(h.get(1).path("oldValue").path("reason").asString()).isEqualTo("기술 컬럼");
        assertThat(h.get(1).path("newValue").isNull()).isTrue();
    }

    @Test
    void onlyABaOfTheItemsBizOrAnAdminSetsOrUndoesIt() {
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        long io = create(ba, "SCREEN_IO", s1, "IO-1", biz);
        long elsewhere = create(otherBa, "SCREEN", null, "SCR-9", otherBiz);
        TestSession dev = user(Role.DEV, "K" + run);
        TestSession business = user(Role.BUSINESS);

        assertThat(setAside(otherBa, List.of(s1), "사유").status()).isEqualTo(403);
        assertThat(setAside(dev, List.of(s1), "사유").status()).isEqualTo(403);
        assertThat(setAside(business, List.of(s1), "사유").status()).isEqualTo(403);
        // One item of another 업무 refuses the whole request.
        assertThat(setAside(ba, List.of(s1, elsewhere), "사유").status()).isEqualTo(403);
        assertThat(notApplicable(matrix())).doesNotContainKeys(s1, elsewhere);

        assertThat(setAside(ba, List.of(io), "사유").status()).as("a child takes its parent's 업무").isEqualTo(200);
        assertThat(setAside(admin(), List.of(s1, elsewhere), "사유").status()).isEqualTo(200);
        assertThat(undo(otherBa, List.of(s1)).status()).isEqualTo(403);
        assertThat(undo(dev, List.of(s1)).status()).isEqualTo(403);
        assertThat(undo(ba, List.of(s1)).status()).isEqualTo(200);
        assertThat(undo(otherBa, List.of(elsewhere)).status()).isEqualTo(200);
    }

    @Test
    void aReasonIsOneLineAndRequired() {
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        assertThat(setAside(ba, List.of(s1), "  ").status()).isEqualTo(400);
        assertThat(setAside(ba, List.of(s1), null).status()).isEqualTo(400);
        assertThat(setAside(ba, List.of(s1), "둘째\n줄").status()).isEqualTo(400);
        assertThat(setAside(ba, List.of(s1), "가".repeat(201)).status()).isEqualTo(400);
        assertThat(setAside(ba, List.of(), "사유").status()).isEqualTo(400);
        assertThat(notApplicable(matrix())).doesNotContainKey(s1);
        assertThat(setAside(ba, List.of(s1), "  앞뒤 공백  ").status()).isEqualTo(200);
        assertThat(notApplicable(matrix()).get(s1).path("reason").asString()).isEqualTo("앞뒤 공백");
    }

    @Test
    void aRequirementIsNeverSetAside() {
        long ba1 = baReq("REQ-B-K5", biz);
        assertThat(setAside(ba, List.of(ba1), "사유").status()).isEqualTo(400);
    }

    @Test
    void theStatusCountsLeaveItOutAndCountItBesideTheGap() {
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        long s2 = create(ba, "SCREEN", null, "SCR-2", biz);
        long s3 = create(ba, "SCREEN", null, "SCR-3", biz);
        setAside(ba, List.of(s1, s2), "현행 화면 그대로 씁니다");

        JsonNode status = admin().get("/api/projects/" + p + "/status?biz=" + biz).json();
        int gap = 0;
        for (JsonNode g : status.path("gaps")) {
            if (g.path("gap").asString().equals("NEW_WITHOUT_REQ") && g.path("type").asString().equals("SCREEN")) gap += g.path("count").asInt();
        }
        assertThat(gap).isEqualTo(1);
        int na = 0;
        for (JsonNode n : status.path("notApplicable")) if (n.path("bizId").asLong() == biz) na += n.path("count").asInt();
        assertThat(na).isEqualTo(2);
        assertThat(admin().get("/api/projects/" + p + "/status/gaps/NEW_WITHOUT_REQ?type=SCREEN").json().path("ids").toString())
                .contains(String.valueOf(s3)).doesNotContain(String.valueOf(s1));
    }

    @Test
    void aLinkedItemLeavesTheNotApplicableListAndItsMarkStays() {
        long ba1 = baReq("REQ-B-K6", biz);
        long s1 = create(ba, "SCREEN", null, "SCR-1", biz);
        setAside(ba, List.of(s1), "사유");
        link(ba, ba1, List.of(s1));
        JsonNode m = matrix();
        assertThat(notApplicable(m)).doesNotContainKey(s1);
        assertThat(newWithoutReq(m)).doesNotContain(s1);
        assertThat(jdbc.sql("select count(*) from not_applicable where item_id = ?").param(s1).query(Long.class).single()).isEqualTo(1);
    }
}
