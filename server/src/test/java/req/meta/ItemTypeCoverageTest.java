package req.meta;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.ItemService;
import req.item.NewItem;
import req.link.LinkService;
import req.matrix.Gap;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/**
 * Every item type through every place that lists types, so a new {@link ItemType} one of them does not know fails here:
 * /api/meta, the default templates, the 추적표 and 누락 점검, 현황, 개발 명세, search, 연결 보기, the link suggestions of
 * every link pair, the Excel export and 기준선. One item of each type in a project of its own, a child under an item of
 * its parent type; one BA 요구사항 names every 산출물 and child, under a 현업 요구사항 and an RFP 요구사항, and so does one IT 요건,
 * under the same RFP 요구사항 and beside that BA 요구사항.
 */
class ItemTypeCoverageTest extends IntegrationTest {

    @Autowired ItemService items;
    @Autowired LinkService links;
    @Autowired ProjectService projects;
    @Autowired UserDirectory directory;

    private UserPrincipal admin;
    private long p;
    private String token;
    private final Map<ItemType, Long> one = new EnumMap<>(ItemType.class);

    @BeforeEach
    void oneOfEach() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        token = UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        p = projects.createProject("V" + token.substring(0, 7).toUpperCase(), "유형 점검", null);
        long biz = projects.createBiz(p, "CV", "점검").id();
        for (ItemType t : ItemType.values()) if (t.parent() == null) one.put(t, create(t, null, biz));
        for (ItemType t : ItemType.values()) if (t.parent() != null) one.put(t, create(t, one.get(t.parent()), null));
        long ba = one.get(ItemType.BA_REQ);
        links.add(admin, LinkType.GOAL_REQ, one.get(ItemType.GOAL), one.get(ItemType.BIZ_REQ), Map.of());
        links.add(admin, LinkType.REFINES, one.get(ItemType.BIZ_REQ), ba, Map.of());
        long it = one.get(ItemType.IT_REQ);
        links.add(admin, LinkType.GOAL_IT, one.get(ItemType.GOAL), it, Map.of());
        links.add(admin, LinkType.IT_BA, it, ba, Map.of());
        for (ItemType t : ItemType.values()) {
            if (t.kind() == ItemType.Kind.REQUIREMENT) continue;
            links.add(admin, LinkType.REQ_ITEM, ba, one.get(t), Map.of());
            links.add(admin, LinkType.REQ_ITEM, it, one.get(t), Map.of());
        }
    }

    private long create(ItemType type, Long parent, Long biz) {
        Map<String, Object> values = new HashMap<>(Map.of("name", "점검 " + token + " " + type.name()));
        if (biz != null) values.put("biz", biz);
        var r = items.apply(admin, p, new Batch(List.of(new NewItem(type, parent, null, values)), List.of(), List.of(), List.of(), List.of()));
        assertThat(r.rejected()).as(type.name()).isEmpty();
        return r.createdIds().get(0);
    }

    private static List<Long> ids(JsonNode array) {
        List<Long> out = new ArrayList<>();
        array.forEach(n -> out.add(n.asLong()));
        return out;
    }

    private static TestResponse ok(TestResponse r, String what) {
        assertThat(r.status()).as(what + ": " + r.json()).isEqualTo(200);
        return r;
    }

    @Test
    void metaAndTheDefaultTemplatesKnowEveryType() {
        TestSession s = admin();
        List<String> codes = s.get("/api/meta").json().path("itemTypes").valueStream().map(t -> t.path("code").asString()).toList();
        for (ItemType t : ItemType.values()) {
            assertThat(codes).contains(t.name());
            JsonNode template = ok(s.get("/api/projects/" + p + "/templates/" + t.name()), t + " template").json();
            assertThat(template.path("fields")).as(t + " fields").isNotEmpty();
            if (t.body() == ItemType.Body.DOCUMENT) assertThat(template.path("document").asBoolean()).as(t + " document").isTrue();
        }
    }

    @Test
    void theTraceMatrixShowsEvery산출물ABaRequirementOrAnItRequirementNamesAndEveryGapListAnswersForEveryType() {
        TestSession s = admin();
        JsonNode m = ok(s.get("/api/projects/" + p + "/trace-matrix"), "trace-matrix").json();
        List<String> columns = m.path("columns").valueStream().map(c -> c.path("type").asString()).toList();
        JsonNode row = m.path("rows").valueStream().filter(r -> r.path("req").asLong() == one.get(ItemType.BA_REQ)).findFirst().orElseThrow();
        assertThat(row.path("goal").asLong()).isEqualTo(one.get(ItemType.GOAL));
        assertThat(row.path("biz").asLong()).isEqualTo(one.get(ItemType.BIZ_REQ));
        JsonNode itRow = m.path("rows").valueStream().filter(r -> r.path("req").asLong() == one.get(ItemType.IT_REQ)).findFirst().orElseThrow();
        assertThat(itRow.path("goal").asLong()).isEqualTo(one.get(ItemType.GOAL));
        assertThat(itRow.path("biz").isNull()).isTrue();
        for (ItemType t : ItemType.values()) {
            if (t.kind() != ItemType.Kind.REQUIREMENT) {
                long id = one.get(t);
                String column = (t.parent() == null ? t : t.parent()).name();
                for (JsonNode r : List.of(row, itRow)) {
                    boolean inCell = columns.contains(column) && ids(r.path("cells").path(column)).contains(id);
                    assertThat(inCell || ids(r.path("tests")).contains(id)).as(t + " in its row").isTrue();
                }
            }
            for (Gap g : Gap.values()) ok(s.get("/api/projects/" + p + "/status/gaps/" + g.name() + "?type=" + t.name()), g + " " + t);
        }
        ok(s.get("/api/projects/" + p + "/status"), "현황");
        ok(s.post("/api/projects/" + p + "/trace-matrix/export", Map.of()), "추적표 export");
    }

    @Test
    void eachItemHasItsSpecTraceSearchHitAndExport() {
        TestSession s = admin();
        for (ItemType t : ItemType.values()) {
            long id = one.get(t);
            JsonNode spec = ok(s.get("/api/items/" + id + "/spec"), t + " spec").json();
            assertThat(spec.path("templates").valueStream().map(x -> x.path("template").path("type").asString()).toList()).as(t + " spec").contains(t.name());
            ok(s.get("/api/items/" + id + "/trace"), t + " trace");
            JsonNode hits = ok(s.get("/api/projects/" + p + "/search?comments=false&types=" + t.name() + "&q=" + token), t + " search").json();
            assertThat(hits.path("items").valueStream().map(h -> h.path("item").path("id").asLong()).toList()).as(t + " search").contains(id);
            ok(s.post("/api/projects/" + p + "/export", Map.of("type", t.name(), "itemIds", List.of(id), "columns", List.of("code", "name"),
                    "widths", Map.of())), t + " export");
        }
        for (ItemType req : List.of(ItemType.BA_REQ, ItemType.IT_REQ)) {
            JsonNode spec = s.get("/api/items/" + one.get(req) + "/spec").json();
            List<String> below = spec.path("sections").valueStream().filter(x -> x.path("part").asString().equals("BELOW"))
                    .map(x -> x.path("type").asString()).toList();
            for (ItemType t : ItemType.values()) if (t.kind() != ItemType.Kind.REQUIREMENT) assertThat(below).as(req + " spec").contains(t.name());
        }
        JsonNode programSpec = s.get("/api/items/" + one.get(ItemType.PROGRAM) + "/spec").json();
        List<String> above = programSpec.path("sections").valueStream().filter(x -> x.path("part").asString().equals("ABOVE"))
                .map(x -> x.path("type").asString()).toList();
        assertThat(above).as("개발 명세 of a 산출물: its IT 요건 right after its BA 요구사항").containsSubsequence("BA_REQ", "IT_REQ");
    }

    @Test
    void everyLinkPairHasSuggestionsBothWays() {
        TestSession s = admin();
        for (LinkType l : LinkType.values()) {
            for (LinkType.Pair pair : l.allowedPairs()) {
                String q = "/link-suggestions?type=" + l.name();
                ok(s.get("/api/items/" + one.get(pair.from()) + q + "&dir=out&other=" + pair.to().name()), l + " " + pair + " out");
                ok(s.get("/api/items/" + one.get(pair.to()) + q + "&dir=in&other=" + pair.from().name()), l + " " + pair + " in");
            }
        }
    }

    @Test
    void aBaselineKeepsEveryTypeAndItsTemplate() {
        TestSession s = admin();
        long b = ok(s.post("/api/projects/" + p + "/baselines", Map.of("name", "점검 " + token)), "baseline").json().path("id").asLong();
        for (ItemType t : ItemType.values()) {
            JsonNode list = ok(s.get("/api/projects/" + p + "/baselines/" + b + "/items?type=" + t.name()), t + " baseline").json();
            assertThat(list.path("items").valueStream().map(i -> i.path("id").asLong()).toList()).as(t + " baseline").contains(one.get(t));
            ok(s.get("/api/projects/" + p + "/baselines/" + b + "/templates/" + t.name()), t + " baseline template");
            ok(s.post("/api/projects/" + p + "/export", Map.of("type", t.name(), "itemIds", List.of(one.get(t)), "columns", List.of("code", "name"),
                    "widths", Map.of(), "baselineId", b)), t + " baseline export");
        }
    }
}
