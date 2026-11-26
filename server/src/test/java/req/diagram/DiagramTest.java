package req.diagram;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import req.auth.Role;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import tools.jackson.databind.JsonNode;

/**
 * 논리 ERD and 물리 ERD (P4a) over HTTP and the socket: a diagram stores where items sit and which it shows, never the
 * items or their links, and every item or link it makes goes through the list's own paths.
 */
class DiagramTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(5);

    private final List<TestWs> sockets = new ArrayList<>();
    private long p;
    private String bizCode;
    private long biz;
    private long otherBiz;
    private TestSession ba;
    private TestSession otherBa;
    private TestSession viewer;
    private long baId;

    @BeforeEach
    void setUp() {
        String run = UUID.randomUUID().toString().replace("-", "").substring(0, 6).toUpperCase();
        bizCode = "D" + run;
        ba = user(Role.BA, bizCode);
        otherBa = user(Role.BA, "O" + run);
        viewer = user(Role.VIEWER);
        p = jdbc.sql("select min(id) from project").query(Long.class).single();
        biz = bizId(bizCode);
        otherBiz = bizId("O" + run);
        baId = ba.get("/api/auth/me").json().path("id").asLong();
    }

    @AfterEach
    void closeSockets() {
        sockets.forEach(TestWs::close);
    }

    private long bizId(String code) {
        return jdbc.sql("select id from biz where project_id = ? and code = ?").param(p).param(code).query(Long.class).single();
    }

    private long create(TestSession s, String type, Long parent, String name, Long bizId) {
        var values = new HashMap<String, Object>();
        values.put("name", name);
        if (bizId != null) values.put("biz", bizId);
        var create = new HashMap<String, Object>();
        create.put("type", type);
        create.put("parentId", parent);
        create.put("values", values);
        TestResponse r = s.post("/api/projects/" + p + "/batch", Map.of("creates", List.of(create)));
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path("rejected").isEmpty()).as(r.json().toString()).isTrue();
        return r.json().path("createdIds").get(0).asLong();
    }

    private void batch(String key, long id) {
        TestResponse r = admin().post("/api/projects/" + p + "/batch", Map.of(key, List.of(id)));
        assertThat(r.status()).isEqualTo(200);
        assertThat(r.json().path("rejected").isEmpty()).isTrue();
    }

    /** The 업무 view's payload, stored or not; its {@code diagram} names it. */
    private JsonNode bizView(TestSession s, String type, long bizId) {
        TestResponse r = s.get("/api/projects/" + p + "/diagrams/biz/" + bizId + "/payload?type=" + type);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    /** The 업무 view's row, made by one who may arrange it, as a client does before its first write. */
    private long stored(TestSession s, String type, long bizId) {
        TestResponse r = s.post("/api/projects/" + p + "/diagrams/biz/" + bizId + "?type=" + type, Map.of());
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json().path("id").asLong();
    }

    private List<Long> diagramRows() {
        return List.of(jdbc.sql("select count(*) from diagram").query(Long.class).single(),
                jdbc.sql("select count(*) from diagram_node").query(Long.class).single());
    }

    private JsonNode diagram(TestSession s, long id) {
        TestResponse r = s.get("/api/diagrams/" + id);
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        return r.json();
    }

    private static Map<String, Object> node(long itemId, double x, double y, boolean hidden) {
        var m = new LinkedHashMap<String, Object>();
        m.put("itemId", itemId);
        m.put("x", x);
        m.put("y", y);
        m.put("hidden", hidden);
        return m;
    }

    private static TestResponse place(TestSession s, long diagramId, List<Map<String, Object>> nodes) {
        return s.put("/api/diagrams/" + diagramId + "/nodes", Map.of("nodes", nodes));
    }

    private static List<Long> itemIds(JsonNode payload) {
        var out = new ArrayList<Long>();
        payload.path("items").forEach(n -> out.add(n.path("id").asLong()));
        return out;
    }

    private static Map<Long, List<Double>> positions(JsonNode payload) {
        var out = new LinkedHashMap<Long, List<Double>>();
        payload.path("nodes").forEach(n -> out.put(n.path("itemId").asLong(),
                List.of(n.path("x").asDouble(), n.path("y").asDouble(), n.path("hidden").asBoolean() ? 1.0 : 0.0)));
        return out;
    }

    @Test
    void theBizViewShowsItsBizsItemsAndKeepsTheirPlacesIdempotently() {
        long a = create(ba, "ENTITY", null, "고객", biz);
        long b = create(ba, "ENTITY", null, "계좌", biz);
        long elsewhere = create(admin(), "ENTITY", null, "다른 업무", otherBiz);
        long attr = create(ba, "ENTITY_ATTR", a, "고객번호", null);

        long id = stored(ba, "ENTITY", biz);
        JsonNode first = bizView(ba, "ENTITY", biz);
        assertThat(first.path("diagram").path("id").asLong()).isEqualTo(id);
        assertThat(first.path("diagram").path("name").isNull()).isTrue();
        assertThat(first.path("diagram").path("bizId").asLong()).isEqualTo(biz);
        assertThat(itemIds(first)).containsExactlyInAnyOrder(a, b).doesNotContain(elsewhere);
        assertThat(first.path("nodes").isEmpty()).as("nothing is placed until someone places it").isTrue();
        assertThat(first.path("children").get(0).path("id").asLong()).isEqualTo(attr);
        assertThat(bizView(viewer, "ENTITY", biz).path("diagram").path("id").asLong()).as("one 업무 view per 업무").isEqualTo(id);

        List<Map<String, Object>> nodes = List.of(node(a, 10, 20, false), node(b, 30.5, -40, false));
        assertThat(place(ba, id, nodes).status()).isEqualTo(200);
        Map<Long, List<Double>> placed = positions(diagram(ba, id));
        assertThat(placed).containsEntry(a, List.of(10.0, 20.0, 0.0)).containsEntry(b, List.of(30.5, -40.0, 0.0));

        TestResponse again = place(ba, id, nodes);
        assertThat(again.status()).as("a retry is answered as the first").isEqualTo(200);
        assertThat(positions(diagram(ba, id))).isEqualTo(placed);

        assertThat(place(ba, id, List.of(node(b, 30.5, -40, true))).status()).isEqualTo(200);
        JsonNode hidden = diagram(ba, id);
        assertThat(itemIds(hidden)).as("taken off the diagram, still in the list").containsExactly(a);
        assertThat(ba.get("/api/items/" + b).json().path("name").asString()).isEqualTo("계좌");

        assertThat(place(ba, id, List.of(node(b, 5, 6, false))).status()).isEqualTo(200);
        assertThat(itemIds(diagram(ba, id))).containsExactlyInAnyOrder(a, b);
    }

    @Test
    void readingABizViewStoresNothingUntilOneWhoMayArrangeItStoresItsRow() {
        long a = create(ba, "ENTITY", null, "고객", biz);
        long b = create(ba, "ENTITY", null, "계좌", biz);
        String lookup = "/api/projects/" + p + "/diagrams/biz/" + biz + "?type=ENTITY";
        List<Long> before = diagramRows();

        for (TestSession s : List.of(viewer, ba)) {
            TestResponse found = s.get(lookup);
            assertThat(found.status()).as(found.json().toString()).isEqualTo(200);
            assertThat(found.json().path("id").isNull()).as("nothing stored: no id").isTrue();
            assertThat(found.json().path("bizId").asLong()).isEqualTo(biz);
            JsonNode view = bizView(s, "ENTITY", biz);
            assertThat(view.path("diagram").path("id").isNull()).isTrue();
            assertThat(itemIds(view)).containsExactlyInAnyOrder(a, b);
            assertThat(view.path("nodes").isEmpty()).isTrue();
        }
        assertThat(diagramRows()).as("a read never writes").isEqualTo(before);

        for (TestSession s : List.of(viewer, otherBa)) {
            assertThat(s.post(lookup, Map.of()).status()).isEqualTo(403);
        }
        assertThat(diagramRows()).isEqualTo(before);

        long id = stored(ba, "ENTITY", biz);
        assertThat(stored(ba, "ENTITY", biz)).as("one row per 업무 view").isEqualTo(id);
        assertThat(viewer.get(lookup).json().path("id").asLong()).isEqualTo(id);
        assertThat(bizView(viewer, "ENTITY", biz).path("diagram").path("id").asLong()).isEqualTo(id);
        assertThat(place(ba, id, List.of(node(a, 1, 2, false))).status()).isEqualTo(200);
        assertThat(positions(bizView(viewer, "ENTITY", biz))).containsEntry(a, List.of(1.0, 2.0, 0.0));
    }

    @Test
    void aNamedDiagramShowsTheItemsPlacedInItFromAnyBiz() {
        long mine = create(ba, "TABLE", null, "TB_CUST", biz);
        long theirs = create(admin(), "TABLE", null, "TB_ACCT", otherBiz);
        long column = create(admin(), "TABLE_COLUMN", theirs, "ACCT_NO", null);

        TestResponse made = ba.post("/api/projects/" + p + "/diagrams", Map.of("type", "TABLE", "name", "고객 주제영역", "bizId", biz));
        assertThat(made.status()).as(made.json().toString()).isEqualTo(200);
        long id = made.json().path("id").asLong();
        assertThat(diagram(ba, id).path("items").isEmpty()).isTrue();

        assertThat(place(ba, id, List.of(node(mine, 0, 0, false), node(theirs, 300, 0, false))).status()).isEqualTo(200);
        JsonNode both = diagram(viewer, id);
        assertThat(itemIds(both)).containsExactlyInAnyOrder(mine, theirs);
        assertThat(both.path("children").get(0).path("id").asLong()).isEqualTo(column);

        assertThat(place(ba, id, List.of(node(theirs, 300, 0, true))).status()).isEqualTo(200);
        assertThat(itemIds(diagram(ba, id))).containsExactly(mine);

        JsonNode list = ba.get("/api/projects/" + p + "/diagrams?type=TABLE").json();
        List<Long> named = new ArrayList<>();
        list.forEach(d -> named.add(d.path("id").asLong()));
        assertThat(named).contains(id);
        assertThat(ba.get("/api/projects/" + p + "/diagrams?type=ENTITY").json().toString()).doesNotContain("고객 주제영역");
    }

    @Test
    void arrangingIsRefusedWithoutTheRightToWriteInTheDiagramsBiz() {
        long a = create(ba, "ENTITY", null, "고객", biz);
        long id = stored(ba, "ENTITY", biz);

        for (TestSession s : List.of(viewer, otherBa)) {
            assertThat(place(s, id, List.of(node(a, 1, 2, false))).status()).isEqualTo(403);
            assertThat(s.post("/api/diagrams/" + id + "/items", Map.of("name", "몰래", "x", 0, "y", 0)).status()).isEqualTo(403);
            assertThat(s.post("/api/projects/" + p + "/diagrams", Map.of("type", "ENTITY", "name", "몰래", "bizId", biz)).status())
                    .isEqualTo(403);
        }
        assertThat(diagram(viewer, id).path("nodes").isEmpty()).as("reading is open to everyone; nothing was stored").isTrue();
        assertThat(jdbc.sql("select count(*) from item where project_id = ? and name = '몰래'").param(p).query(Long.class).single()).isZero();
        assertThat(jdbc.sql("select count(*) from diagram where project_id = ? and name = '몰래'").param(p).query(Long.class).single()).isZero();

        long elsewhere = create(admin(), "TABLE", null, "다른 종류", biz);
        assertThat(place(ba, id, List.of(node(elsewhere, 0, 0, false))).status()).as("a 테이블 on the 논리 ERD").isEqualTo(400);
    }

    @Test
    void addingABoxAddsAListRowThroughTheBatchPath() {
        long id = stored(ba, "ENTITY", biz);
        TestResponse r = ba.post("/api/diagrams/" + id + "/items", Map.of("name", "주문", "x", 120, "y", 80));
        TestResponse coded = ba.post("/api/diagrams/" + id + "/items", Map.of("name", "주문상세", "code", "ORD_DTL", "x", 0, "y", 0));
        assertThat(coded.json().path("item").path("code").asString()).isEqualTo("ORD_DTL");
        assertThat(r.status()).as(r.json().toString()).isEqualTo(200);
        long item = r.json().path("item").path("id").asLong();
        assertThat(r.json().path("item").path("bizId").asLong()).isEqualTo(biz);
        assertThat(r.json().path("item").path("code").asString()).startsWith("ENT-");

        JsonNode list = ba.get("/api/projects/" + p + "/items?type=ENTITY").json();
        List<Long> rows = new ArrayList<>();
        list.path("items").forEach(n -> rows.add(n.path("id").asLong()));
        assertThat(rows).contains(item);
        JsonNode history = ba.get("/api/items/" + item + "/history").json();
        assertThat(history.get(0).path("op").asString()).isEqualTo("CREATE");
        assertThat(history.get(0).path("changedBy").asLong()).isEqualTo(baId);
        assertThat(positions(diagram(ba, id))).containsEntry(item, List.of(120.0, 80.0, 0.0));
    }

    @Test
    void aLinkMadeFromTheDiagramIsTheListsLink() {
        long a = create(ba, "ENTITY", null, "고객", biz);
        long b = create(ba, "ENTITY", null, "계좌", biz);
        long id = stored(ba, "ENTITY", biz);

        TestResponse made = ba.post("/api/links", Map.of("type", "ERD_REL", "fromId", a, "toId", b,
                "attrs", Map.of("cardinality", "1:N", "label", "보유")));
        assertThat(made.status()).as(made.json().toString()).isEqualTo(200);
        JsonNode link = diagram(ba, id).path("links").get(0);
        assertThat(link.path("type").asString()).isEqualTo("ERD_REL");
        assertThat(link.path("fromId").asLong()).isEqualTo(a);
        assertThat(link.path("attrs").path("cardinality").asString()).isEqualTo("1:N");
        assertThat(link.path("attrs").path("label").asString()).isEqualTo("보유");
        for (long end : List.of(a, b)) {
            assertThat(ba.get("/api/items/" + end + "/history").json().toString()).contains("link.ERD_REL");
        }
        TestResponse reverse = ba.post("/api/links", Map.of("type", "ERD_REL", "fromId", b, "toId", a, "attrs", Map.of("cardinality", "1:1")));
        assertThat(reverse.status()).as("the lateral rule: one relation per pair either way").isEqualTo(409);
        assertThat(reverse.json().path("code").asString()).isEqualTo("DUPLICATE_LINK");
    }

    @Test
    void aTrashedItemLeavesEveryDiagramAndComesBackWhereItWas() {
        long a = create(ba, "ENTITY", null, "고객", biz);
        long b = create(ba, "ENTITY", null, "계좌", biz);
        long attr = create(ba, "ENTITY_ATTR", a, "고객번호", null);
        ba.post("/api/links", Map.of("type", "ERD_REL", "fromId", a, "toId", b, "attrs", Map.of("cardinality", "1:N")));
        long view = stored(ba, "ENTITY", biz);
        long named = ba.post("/api/projects/" + p + "/diagrams", Map.of("type", "ENTITY", "name", "주제", "bizId", biz)).json().path("id").asLong();
        for (long d : List.of(view, named)) assertThat(place(ba, d, List.of(node(a, 7, 8, false), node(b, 9, 10, false))).status()).isEqualTo(200);

        batch("deletes", a);
        for (long d : List.of(view, named)) {
            JsonNode gone = diagram(ba, d);
            assertThat(itemIds(gone)).containsExactly(b);
            assertThat(positions(gone)).doesNotContainKey(a);
            assertThat(gone.path("children").isEmpty()).as("its 속성 go with it").isTrue();
            assertThat(gone.path("links").isEmpty()).isTrue();
        }

        batch("restores", a);
        for (long d : List.of(view, named)) {
            JsonNode back = diagram(ba, d);
            assertThat(positions(back)).containsEntry(a, List.of(7.0, 8.0, 0.0));
            assertThat(back.path("children").get(0).path("id").asLong()).isEqualTo(attr);
        }
    }

    // ---- live

    private TestWs open(TestSession s) {
        TestWs ws = s.ws();
        sockets.add(ws);
        ws.send(Map.of("t", "hello", "build", "dev"));
        ws.poll("hello", WAIT);
        return ws;
    }

    private static void barrier(TestWs ws) {
        ws.send(Map.of("t", "ping"));
        ws.poll("pong", WAIT);
    }

    private static Map<String, Object> drag(long diagram, long item, double x, double y, boolean end) {
        return Map.of("t", "drag", "diagram", diagram, "end", end, "nodes", List.of(Map.of("item", item, "x", x, "y", y)));
    }

    @Test
    void whoeverHasTheTypesListOpenHearsOfEachDiagramMadeRenamedOrDeleted() {
        TestWs logical = open(viewer);
        TestWs physical = open(viewer);
        logical.send(Map.of("t", "sub", "project", p, "type", "ENTITY"));
        physical.send(Map.of("t", "sub", "project", p, "type", "TABLE"));
        barrier(logical);
        barrier(physical);

        long id = ba.post("/api/projects/" + p + "/diagrams", Map.of("type", "ENTITY", "name", "고객 주제", "bizId", biz)).json().path("id").asLong();
        JsonNode made = logical.poll("diagrams", WAIT);
        assertThat(made.path("project").asLong()).isEqualTo(p);
        assertThat(made.path("type").asString()).isEqualTo("ENTITY");
        assertThat(made.path("diagram").path("id").asLong()).isEqualTo(id);
        assertThat(made.path("diagram").path("name").asString()).isEqualTo("고객 주제");
        assertThat(made.path("deleted").asBoolean()).isFalse();

        assertThat(ba.patch("/api/diagrams/" + id, Map.of("name", "고객 영역")).status()).isEqualTo(200);
        JsonNode renamed = logical.poll("diagrams", WAIT);
        assertThat(renamed.path("diagram").path("id").asLong()).isEqualTo(id);
        assertThat(renamed.path("diagram").path("name").asString()).isEqualTo("고객 영역");

        assertThat(ba.delete("/api/diagrams/" + id, null).status()).isEqualTo(200);
        JsonNode gone = logical.poll("diagrams", WAIT);
        assertThat(gone.path("diagram").path("id").asLong()).isEqualTo(id);
        assertThat(gone.path("deleted").asBoolean()).isTrue();

        long view = stored(ba, "ENTITY", biz);
        JsonNode first = logical.poll("diagrams", WAIT);
        assertThat(first.path("diagram").path("id").asLong()).as("a 업무 view's first row: its readers follow it from here").isEqualTo(view);
        assertThat(first.path("diagram").path("name").isNull()).isTrue();
        assertThat(first.path("diagram").path("bizId").asLong()).isEqualTo(biz);
        stored(ba, "ENTITY", biz);
        barrier(logical);
        assertThat(logical.inbox().stream().map(m -> m.path("t").asString())).as("only when the row is made").doesNotContain("diagrams");
        barrier(physical);
        assertThat(physical.inbox().stream().map(m -> m.path("t").asString())).as("the 테이블 list hears nothing").doesNotContain("diagrams");
    }

    @Test
    void aBoxBeingMovedIsSeenMovingAndItsPlaceReachesEveryViewer() {
        long a = create(ba, "ENTITY", null, "고객", biz);
        long id = stored(ba, "ENTITY", biz);
        TestWs mover = open(ba);
        TestWs watcher = open(viewer);
        for (TestWs ws : List.of(mover, watcher)) {
            ws.send(Map.of("t", "dsub", "diagram", id));
            barrier(ws);
        }

        mover.send(drag(id, a, 50, 60, false));
        JsonNode seen = watcher.poll("drag", WAIT);
        assertThat(seen.path("diagram").asLong()).isEqualTo(id);
        assertThat(seen.path("by").asLong()).isEqualTo(baId);
        assertThat(seen.path("name").asString()).isNotEmpty();
        assertThat(seen.path("color").asString()).startsWith("#");
        assertThat(seen.path("end").asBoolean()).isFalse();
        assertThat(seen.path("nodes").get(0).path("item").asLong()).isEqualTo(a);
        assertThat(seen.path("nodes").get(0).path("x").asDouble()).isEqualTo(50.0);
        barrier(mover);
        assertThat(mover.inbox().stream().map(m -> m.path("t").asString())).as("the mover is not sent its own drag").doesNotContain("drag");

        watcher.send(drag(id, a, 0, 0, false));
        assertThat(watcher.poll("error", WAIT).path("code").asString()).isEqualTo("FORBIDDEN");
        barrier(mover);
        assertThat(mover.inbox().stream().map(m -> m.path("t").asString())).doesNotContain("drag");

        assertThat(place(ba, id, List.of(node(a, 50, 60, false))).status()).isEqualTo(200);
        for (TestWs ws : List.of(mover, watcher)) {
            JsonNode placed = ws.poll("diagram", WAIT);
            assertThat(placed.path("diagram").asLong()).isEqualTo(id);
            assertThat(placed.path("by").asLong()).isEqualTo(baId);
            JsonNode n = placed.path("nodes").get(0);
            assertThat(n.path("itemId").asLong()).isEqualTo(a);
            assertThat(n.path("x").asDouble()).isEqualTo(50.0);
            assertThat(n.path("version").asLong()).isPositive();
        }

        watcher.send(Map.of("t", "dunsub", "diagram", id));
        barrier(watcher);
        mover.send(drag(id, a, 1, 1, true));
        barrier(mover);
        barrier(watcher);
        assertThat(watcher.inbox().stream().map(m -> m.path("t").asString())).as("no drag after dunsub").doesNotContain("drag");
    }
}
