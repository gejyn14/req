package req.sync;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import org.apache.catalina.Context;
import org.apache.catalina.Session;
import org.apache.catalina.session.ManagerBase;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.tomcat.TomcatWebServer;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.test.context.TestPropertySource;
import req.auth.Role;
import req.auth.UserDirectory;
import req.auth.UserPrincipal;
import req.item.Batch;
import req.item.BatchResult;
import req.item.ItemService;
import req.item.NewItem;
import req.meta.ItemType;
import req.project.ProjectService;
import req.support.IntegrationTest;
import req.support.TestResponse;
import req.support.TestSession;
import req.support.TestWs;
import req.template.TemplateService;
import tools.jackson.databind.JsonNode;

@TestPropertySource(properties = "req.build.id=0.1.0-2")
class SyncHubTest extends IntegrationTest {

    private static final Duration WAIT = Duration.ofSeconds(5);
    private static final List<String> PALETTE = List.of("#d9480f", "#7048e8", "#2b8a3e", "#c2255c", "#1971c2", "#e67700",
            "#0c8599", "#5f3dc4", "#a61e4d", "#364fc7");

    @Autowired ItemService items;
    @Autowired ProjectService projects;
    @Autowired TemplateService templates;
    @Autowired UserDirectory directory;
    @Autowired WebServerApplicationContext server;

    private final List<TestWs> sockets = new ArrayList<>();
    private UserPrincipal admin;
    private long p;

    @BeforeEach
    void setUp() {
        admin = directory.principal(jdbc.sql("select id from app_user where login = 'admin'").query(Long.class).single());
        p = projects.createProject("W" + UUID.randomUUID().toString().substring(0, 8), "동기화", null);
    }

    @org.junit.jupiter.api.AfterEach
    void closeSockets() {
        sockets.forEach(TestWs::close);
    }

    // ---- helpers

    /** A socket that has said hello. */
    private TestWs open(TestSession s) {
        TestWs ws = s.ws();
        sockets.add(ws);
        ws.send(Map.of("t", "hello", "build", "dev"));
        ws.poll("hello", WAIT);
        return ws;
    }

    private static Map<String, Object> key(String t, long project, ItemType type, Long parent) {
        var m = new LinkedHashMap<String, Object>();
        m.put("t", t);
        m.put("project", project);
        m.put("type", type.name());
        m.put("parent", parent);
        return m;
    }

    /** Subscribes and waits until the server has handled it (messages on one socket are handled in order). */
    private void sub(TestWs ws, ItemType type, Long parent) {
        ws.send(key("sub", p, type, parent));
        barrier(ws);
    }

    private static void barrier(TestWs ws) {
        ws.send(Map.of("t", "ping"));
        ws.poll("pong", WAIT);
    }

    private long create(ItemType type, Long parent, String name) {
        BatchResult r = items.apply(admin, p, new Batch(List.of(new NewItem(type, parent, null, Map.of("name", name))), List.of(),
                List.of(), List.of(), List.of()));
        assertThat(r.rejected()).isEmpty();
        return r.createdIds().get(0);
    }

    private static Map<String, Object> edit(long itemId, String field, Object value) {
        var e = new HashMap<String, Object>();
        e.put("itemId", itemId);
        e.put("field", field);
        e.put("value", value);
        return e;
    }

    private Map<String, Object> batch(String op, Map<String, Object> body) {
        return Map.of("t", "batch", "op", op, "project", p, "batch", body);
    }

    private Map<String, Object> editBatch(String op, long itemId, String name) {
        return batch(op, Map.of("edits", List.of(edit(itemId, "name", name))));
    }

    private static String op() {
        return UUID.randomUUID().toString();
    }

    private long idOf(TestSession s) {
        return s.get("/api/auth/me").json().path("id").asLong();
    }

    private static List<Long> ids(JsonNode array) {
        var out = new ArrayList<Long>();
        array.forEach(n -> out.add(n.isObject() ? n.path("id").asLong() : n.asLong()));
        return out;
    }

    // ---- items

    @Test
    void editReachesOtherSubscriberUnder300ms() {
        long item = create(ItemType.SCREEN, null, "처음");
        TestSession aSession = admin();
        TestWs a = open(aSession);
        TestWs b = open(user(Role.VIEWER));
        sub(a, ItemType.SCREEN, null);
        sub(b, ItemType.SCREEN, null);

        a.send(editBatch(op(), item, "예열")); // first batch warms the path
        b.poll("items", WAIT);
        a.poll("ack", WAIT);
        a.poll("items", WAIT);

        String op = op();
        long start = System.nanoTime();
        a.send(editBatch(op, item, "바뀐 이름"));
        JsonNode got = b.poll("items", Duration.ofMillis(300));
        long elapsedMs = (System.nanoTime() - start) / 1_000_000;

        assertThat(elapsedMs).isLessThan(300);
        assertThat(got.path("project").asLong()).isEqualTo(p);
        assertThat(got.path("type").asString()).isEqualTo("SCREEN");
        assertThat(got.path("parent").isNull()).isTrue();
        assertThat(got.path("by").asLong()).isEqualTo(admin.id());
        assertThat(got.path("items").get(0).path("id").asLong()).isEqualTo(item);
        assertThat(got.path("items").get(0).path("name").asString()).isEqualTo("바뀐 이름");
        assertThat(got.path("deleted").isArray()).isTrue();

        JsonNode ack = a.poll("ack", WAIT);
        assertThat(ack.path("op").asString()).isEqualTo(op);
        assertThat(ack.path("batchId").asString()).isNotEmpty().isEqualTo(got.path("batchId").asString());
        assertThat(ack.path("rejected").isEmpty()).isTrue();
        assertThat(a.poll("items", WAIT).path("batchId").asString()).isEqualTo(ack.path("batchId").asString()); // the sender gets it too
    }

    @Test
    void createAndDeleteBroadcast() {
        TestWs a = open(admin());
        sub(a, ItemType.SCREEN, null);
        String op = op();
        a.send(batch(op, Map.of("creates", List.of(Map.of("type", "SCREEN", "values", Map.of("name", "새 화면"))))));
        JsonNode ack = a.poll("ack", WAIT);
        long created = ack.path("createdIds").get(0).asLong();
        assertThat(ids(a.poll("items", WAIT).path("items"))).containsExactly(created);

        a.send(batch(op(), Map.of("deletes", List.of(created))));
        JsonNode deleted = a.poll("items", WAIT);
        assertThat(ids(deleted.path("deleted"))).containsExactly(created);
        assertThat(deleted.path("items").isEmpty()).isTrue();
    }

    @Test
    void senderGetsItsItemsBeforeItsAck() {
        TestWs a = open(admin());
        sub(a, ItemType.SCREEN, null);
        a.poll("presence", WAIT); // a subscriber gets the whole presence list first (empty here)
        String op = op();
        a.send(batch(op, Map.of("creates", List.of(Map.of("type", "SCREEN", "values", Map.of("name", "순서"))))));

        JsonNode first = a.next(WAIT);
        JsonNode second = a.next(WAIT);
        assertThat(first.path("t").asString()).isEqualTo("items");
        assertThat(second.path("t").asString()).isEqualTo("ack");
        assertThat(second.path("op").asString()).isEqualTo(op);
        long created = second.path("createdIds").get(0).asLong();
        assertThat(ids(first.path("items"))).containsExactly(created);
        assertThat(first.path("batchId").asString()).isEqualTo(second.path("batchId").asString());
    }

    @Test
    void unsubscribedDoesNotReceive() {
        long item = create(ItemType.SCREEN, null, "화면");
        TestWs a = open(admin());
        TestWs c = open(user(Role.VIEWER));
        TestWs d = open(user(Role.VIEWER));
        sub(a, ItemType.SCREEN, null);
        sub(c, ItemType.PROGRAM, null);
        sub(d, ItemType.SCREEN, null);
        d.send(key("unsub", p, ItemType.SCREEN, null));
        barrier(d);

        a.send(editBatch(op(), item, "바뀜"));
        a.poll("items", WAIT);
        assertThat(c.pollOrNull("items", Duration.ofMillis(500))).isNull();
        assertThat(d.pollOrNull("items", Duration.ofMillis(100))).isNull();
    }

    @Test
    void duplicateOpAppliedOnce() {
        long item = create(ItemType.SCREEN, null, "화면");
        TestWs a = open(admin());
        String op = op();
        a.send(editBatch(op, item, "한 번만"));
        JsonNode first = a.poll("ack", WAIT);
        a.send(editBatch(op, item, "한 번만"));
        JsonNode second = a.poll("ack", WAIT);

        assertThat(second).isEqualTo(first);
        assertThat(jdbc.sql("select count(*) from item_history where item_id = ? and op = 'UPDATE'").param(item)
                .query(Long.class).single()).isEqualTo(1);
    }

    @Test
    void duplicateOpOnTwoSocketsAtOnceAppliedOnce() throws Exception {
        TestWs a1 = open(admin());
        TestWs a2 = open(admin());
        String op = op();
        String name = "동시 " + UUID.randomUUID();
        Map<String, Object> msg = batch(op, Map.of("creates", List.of(Map.of("type", "SCREEN", "values", Map.of("name", name)))));
        var go = new CountDownLatch(1);
        var s1 = CompletableFuture.runAsync(() -> { await(go); a1.send(msg); });
        var s2 = CompletableFuture.runAsync(() -> { await(go); a2.send(msg); });
        go.countDown();
        s1.get();
        s2.get();

        JsonNode ack1 = a1.poll("ack", WAIT);
        JsonNode ack2 = a2.poll("ack", WAIT);
        assertThat(ack2).isEqualTo(ack1);
        assertThat(jdbc.sql("select count(*) from item where project_id = ? and name = ?").param(p).param(name)
                .query(Long.class).single()).isEqualTo(1);
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await();
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void rejectedCellsInAck() {
        long item = create(ItemType.SCREEN, null, "화면");
        TestWs b = open(admin());
        TestWs v = open(user(Role.VIEWER));
        sub(b, ItemType.SCREEN, null);
        sub(v, ItemType.SCREEN, null);

        v.send(editBatch(op(), item, "안 됨"));
        JsonNode ack = v.poll("ack", WAIT);
        assertThat(ack.path("rejected").get(0).path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(ack.path("rejected").get(0).path("itemId").asLong()).isEqualTo(item);
        assertThat(b.pollOrNull("items", Duration.ofMillis(300))).isNull();
        assertThat(v.pollOrNull("items", Duration.ofMillis(50))).isNull();
    }

    @Test
    void batchErrorIsAnsweredAndRecorded() {
        TestWs a = open(admin());
        var edits = new ArrayList<Map<String, Object>>();
        for (int i = 0; i <= ItemService.MAX_CELLS; i++) edits.add(edit(1, "name", "x"));
        String op = op();
        Map<String, Object> msg = batch(op, Map.of("edits", edits)); // several hundred KB: arrives in many frames
        a.send(msg);
        JsonNode error = a.poll("error", WAIT);
        assertThat(error.path("op").asString()).isEqualTo(op);
        assertThat(error.path("code").asString()).isEqualTo("BATCH_TOO_LARGE");
        a.send(msg);
        assertThat(a.poll("error", WAIT)).isEqualTo(error);
        assertThat(a.pollOrNull("ack", Duration.ofMillis(100))).isNull();
    }

    @Test
    void childSubscriptionScoped() {
        long s1 = create(ItemType.SCREEN, null, "화면1");
        long s2 = create(ItemType.SCREEN, null, "화면2");
        long c1 = create(ItemType.SCREEN_IO, s1, "항목1");
        long c2 = create(ItemType.SCREEN_IO, s2, "항목2");
        TestWs a = open(admin());
        TestWs child1 = open(user(Role.VIEWER));
        TestWs allChildren = open(user(Role.VIEWER));
        TestWs parents = open(user(Role.VIEWER));
        sub(child1, ItemType.SCREEN_IO, s1);
        sub(allChildren, ItemType.SCREEN_IO, null);
        sub(parents, ItemType.SCREEN, null);

        a.send(editBatch(op(), c2, "다른 화면 것"));
        a.poll("ack", WAIT);
        JsonNode all = allChildren.poll("items", WAIT);
        assertThat(all.path("parent").isNull()).isTrue();
        assertThat(ids(all.path("items"))).containsExactly(c2);
        assertThat(child1.pollOrNull("items", Duration.ofMillis(300))).isNull();

        a.send(editBatch(op(), c1, "이 화면 것"));
        JsonNode got = child1.poll("items", WAIT);
        assertThat(got.path("type").asString()).isEqualTo("SCREEN_IO");
        assertThat(got.path("parent").asLong()).isEqualTo(s1);
        assertThat(ids(got.path("items"))).containsExactly(c1);
        assertThat(ids(allChildren.poll("items", WAIT).path("items"))).containsExactly(c1);
        assertThat(parents.pollOrNull("items", Duration.ofMillis(200))).isNull();
    }

    @Test
    void bigBatchSendsReload() {
        TestWs b = open(user(Role.VIEWER));
        sub(b, ItemType.SCREEN, null);
        var creates = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < 501; i++) creates.add(Map.of("type", "SCREEN", "values", Map.of("name", "대량 " + i)));
        TestResponse r = admin().post("/api/projects/" + p + "/batch", Map.of("creates", creates));
        assertThat(r.status()).isEqualTo(200);

        JsonNode reload = b.poll("reload", WAIT);
        assertThat(reload.path("project").asLong()).isEqualTo(p);
        assertThat(reload.path("type").asString()).isEqualTo("SCREEN");
        assertThat(reload.path("parent").isNull()).isTrue();
        assertThat(b.pollOrNull("items", Duration.ofMillis(200))).isNull();
    }

    // ---- links and templates

    @Test
    void linkChangesReachBothEndsLists() {
        long s1 = create(ItemType.SCREEN, null, "화면1");
        long s2 = create(ItemType.SCREEN, null, "화면2");
        long io = create(ItemType.SCREEN_IO, s1, "항목");
        long req = create(ItemType.BA_REQ, null, "요구");
        TestWs reqs = open(user(Role.VIEWER));
        TestWs ioOfS1 = open(user(Role.VIEWER));
        TestWs ioOfS2 = open(user(Role.VIEWER));
        sub(reqs, ItemType.BA_REQ, null);
        sub(ioOfS1, ItemType.SCREEN_IO, s1);
        sub(ioOfS2, ItemType.SCREEN_IO, s2);

        TestSession adminRest = admin();
        TestResponse added = adminRest.post("/api/links", Map.of("type", "REQ_ITEM", "fromId", req, "toId", io));
        assertThat(added.status()).isEqualTo(200);
        long linkId = added.json().path("id").asLong();
        for (TestWs ws : List.of(reqs, ioOfS1)) {
            JsonNode m = ws.poll("links", WAIT);
            assertThat(ids(m.path("added"))).containsExactly(linkId);
            assertThat(m.path("added").get(0).path("toId").asLong()).isEqualTo(io);
            assertThat(ids(m.path("ends"))).containsExactlyInAnyOrder(req, io);
        }
        assertThat(ioOfS2.pollOrNull("links", Duration.ofMillis(200))).isNull();

        assertThat(adminRest.delete("/api/links/" + linkId, null).status()).isEqualTo(200);
        assertThat(ids(reqs.poll("links", WAIT).path("removed"))).containsExactly(linkId);
        assertThat(ids(ioOfS1.poll("links", WAIT).path("removed"))).containsExactly(linkId);
    }

    @Test
    void templateChangePushed() {
        long s1 = create(ItemType.SCREEN, null, "화면");
        TestWs b = open(user(Role.VIEWER));
        TestWs io = open(user(Role.VIEWER));
        sub(b, ItemType.SCREEN, null);
        sub(io, ItemType.SCREEN_IO, s1);
        TestResponse r = admin().post("/api/admin/projects/" + p + "/templates/SCREEN/fields", Map.of("label", "추가 " + UUID.randomUUID(), "type", "TEXT", "required", false));
        assertThat(r.status()).isEqualTo(200);

        JsonNode m = b.poll("template", WAIT);
        assertThat(m.path("project").asLong()).isEqualTo(p);
        assertThat(m.path("type").asString()).isEqualTo("SCREEN");
        assertThat(m.path("version").asInt()).isEqualTo(templates.resolve(p, ItemType.SCREEN, null).version());
        assertThat(io.pollOrNull("template", Duration.ofMillis(200))).isNull();

        assertThat(admin().post("/api/admin/projects/" + p + "/templates/SCREEN_IO/fields", Map.of("label", "추가 " + UUID.randomUUID(), "type", "TEXT", "required", false))
                .status()).isEqualTo(200);
        assertThat(io.poll("template", WAIT).path("type").asString()).isEqualTo("SCREEN_IO");
    }

    // ---- presence

    @Test
    void presenceBroadcast() {
        long x = create(ItemType.SCREEN, null, "화면");
        TestSession aSession = user(Role.BA);
        long aId = idOf(aSession);
        TestWs a = open(aSession);
        TestWs b = open(user(Role.VIEWER));
        sub(a, ItemType.SCREEN, null);
        sub(b, ItemType.SCREEN, null);
        assertThat(b.poll("presence", WAIT).path("users").isEmpty()).isTrue(); // subscribing: the whole list, nobody yet

        Map<String, Object> focus = key("focus", p, ItemType.SCREEN, null);
        focus.put("item", x);
        focus.put("field", "name");
        a.send(focus);

        JsonNode presence = b.poll("presence", WAIT);
        assertThat(presence.path("project").asLong()).isEqualTo(p);
        assertThat(presence.path("type").asString()).isEqualTo("SCREEN");
        JsonNode user = presence.path("joined").get(0);
        assertThat(presence.path("joined").size()).isEqualTo(1);
        assertThat(user.path("id").asLong()).isEqualTo(aId);
        assertThat(user.path("name").asString()).isEqualTo(directory.principal(aId).displayName());
        assertThat(user.path("item").asLong()).isEqualTo(x);
        assertThat(user.path("field").asString()).isEqualTo("name");
        assertThat(user.path("color").asString()).isEqualTo(PALETTE.get((int) (aId % 10)));
    }

    @Test
    void presenceShowsUserOnceAndClearsOnClose() {
        long x = create(ItemType.SCREEN, null, "화면1");
        long y = create(ItemType.SCREEN, null, "화면2");
        TestSession aSession = user(Role.BA);
        TestWs a1 = open(aSession);
        TestWs a2 = open(aSession);
        TestWs b = open(user(Role.VIEWER));
        for (TestWs ws : List.of(a1, a2, b)) sub(ws, ItemType.SCREEN, null);

        Map<String, Object> f1 = key("focus", p, ItemType.SCREEN, null);
        f1.put("item", x);
        f1.put("field", "name");
        a1.send(f1);
        barrier(a1);
        Map<String, Object> f2 = key("focus", p, ItemType.SCREEN, null);
        f2.put("item", y);
        f2.put("field", "code");
        a2.send(f2);

        JsonNode last = waitForPresence(b, users -> users.size() == 1 && users.get(0).path("item").asLong() == y);
        assertThat(last.get(0).path("field").asString()).isEqualTo("code");

        a1.close();
        a2.close();
        waitForPresence(b, users -> users.isEmpty());
    }

    @Test
    void focusWithANonNumericItemIsIgnoredAndTheFieldIsCappedAt100Chars() {
        long x = create(ItemType.SCREEN, null, "화면");
        TestWs a = open(user(Role.BA));
        TestWs b = open(user(Role.VIEWER));
        sub(a, ItemType.SCREEN, null);
        sub(b, ItemType.SCREEN, null);
        assertThat(b.poll("presence", WAIT).path("users").isEmpty()).isTrue(); // subscribing: the whole list, nobody yet

        Map<String, Object> bad = key("focus", p, ItemType.SCREEN, null);
        bad.put("item", "abc");
        bad.put("field", "name");
        a.send(bad);
        barrier(a);
        assertThat(a.pollOrNull("error", Duration.ofMillis(300))).isNull();
        assertThat(b.pollOrNull("presence", Duration.ofMillis(300))).isNull();

        Map<String, Object> wide = key("focus", p, ItemType.SCREEN, null);
        wide.put("item", x);
        wide.put("field", "fields." + "x".repeat(200));
        a.send(wide);
        JsonNode m = waitForPresence(b, users -> users.size() == 1 && users.get(0).path("item").asLong() == x);
        assertThat(m.get(0).path("field").asString()).hasSize(100).startsWith("fields.x");
        assertThat(a.pollOrNull("error", Duration.ofMillis(100))).isNull();
    }

    @Test
    void aLateSubscriberGetsTheWholeListAndTheOthersNothingForItsJoin() {
        long x = create(ItemType.SCREEN, null, "화면");
        TestSession aSession = user(Role.BA);
        long aId = idOf(aSession);
        TestWs a = open(aSession);
        sub(a, ItemType.SCREEN, null);
        assertThat(a.poll("presence", WAIT).path("users").isEmpty()).isTrue(); // subscribing: the whole list, nobody yet
        Map<String, Object> focus = key("focus", p, ItemType.SCREEN, null);
        focus.put("item", x);
        focus.put("field", "name");
        a.send(focus);
        a.poll("presence", WAIT);
        assertThat(a.pollOrNull("presence", Duration.ofMillis(300))).isNull();

        TestWs b = open(user(Role.VIEWER));
        sub(b, ItemType.SCREEN, null); // b views without a cell: nothing changes for a

        JsonNode all = b.poll("presence", WAIT);
        assertThat(all.path("users").size()).isEqualTo(1);
        assertThat(all.path("users").get(0).path("id").asLong()).isEqualTo(aId);
        assertThat(all.path("users").get(0).path("item").asLong()).isEqualTo(x);
        assertThat(a.pollOrNull("presence", Duration.ofMillis(300))).as("a was sent the list again").isNull();
    }

    /**
     * A socket that reconnects while everyone else left gets the whole list, empty, so a client still showing who was
     * there before it dropped shows nobody (a change would only ever add its own user).
     */
    @Test
    void aSocketThatSubscribesToAnEmptiedListGetsTheWholeListEmpty() {
        long x = create(ItemType.SCREEN, null, "화면");
        TestSession aSession = user(Role.BA);
        TestWs a = open(aSession);
        TestWs other = open(user(Role.BA));
        TestWs watcher = open(user(Role.VIEWER)); // views the list on no cell: not shown, sees who is
        for (TestWs ws : List.of(a, other, watcher)) sub(ws, ItemType.SCREEN, null);
        Map<String, Object> focus = key("focus", p, ItemType.SCREEN, null);
        focus.put("item", x);
        focus.put("field", "name");
        other.send(focus);
        waitForPresence(a, users -> users.size() == 1);

        a.close(); // a's socket drops (Wi-Fi, sleep)
        other.close(); // meanwhile the other user leaves: nobody is on the list
        waitForPresence(watcher, users -> users.isEmpty());

        TestWs again = open(aSession); // a reconnects and subscribes again
        sub(again, ItemType.SCREEN, null);
        JsonNode all = again.poll("presence", WAIT);
        assertThat(all.has("users")).as("a whole list: %s", all).isTrue();
        assertThat(all.path("users").isEmpty()).as("users: %s", all).isTrue();
    }

    /** What each socket's presence messages so far show (a whole list, then changes). */
    private final Map<TestWs, PresenceView> presenceViews = new HashMap<>();

    /**
     * Polls presence messages until the users they show match (flushes are throttled, so earlier states may arrive
     * first), and returns those users.
     */
    private JsonNode waitForPresence(TestWs ws, java.util.function.Predicate<JsonNode> users) {
        PresenceView view = presenceViews.computeIfAbsent(ws, k -> new PresenceView());
        long deadline = System.nanoTime() + WAIT.toNanos();
        while (System.nanoTime() < deadline) {
            JsonNode m = ws.pollOrNull("presence", Duration.ofMillis(500));
            if (m == null) continue;
            view.apply(m);
            if (users.test(view.users())) return view.users();
        }
        throw new AssertionError("no matching presence; inbox " + ws.inbox());
    }

    // ---- protocol

    @Test
    void buildMismatchRequestsReload() {
        TestSession s = user(Role.VIEWER);
        long id = idOf(s);
        TestWs ws = s.ws();
        sockets.add(ws);
        ws.send(Map.of("t", "hello", "build", "0.1.0-1"));
        JsonNode hello = ws.poll("hello", WAIT);
        assertThat(hello.path("build").asString()).isEqualTo("0.1.0-2");
        assertThat(hello.path("reload").asBoolean()).isTrue();
        assertThat(hello.path("user").path("id").asLong()).isEqualTo(id);
        assertThat(hello.path("user").path("name").asString()).isEqualTo(directory.principal(id).displayName());
        assertThat(hello.path("user").path("color").asString()).isEqualTo(PALETTE.get((int) (id % 10)));

        ws.send(Map.of("t", "hello", "build", "dev"));
        assertThat(ws.poll("hello", WAIT).path("reload").asBoolean()).isFalse();
        ws.send(Map.of("t", "hello", "build", "0.1.0-2"));
        assertThat(ws.poll("hello", WAIT).path("reload").asBoolean()).isFalse();
    }

    @Test
    void messagesBeforeHelloAndInvalidMessagesAreRefused() {
        TestWs ws = admin().ws();
        sockets.add(ws);
        ws.send(key("sub", p, ItemType.SCREEN, null));
        assertThat(ws.poll("error", WAIT).path("code").asString()).isEqualTo("INVALID_MESSAGE");
        ws.send(Map.of("t", "hello", "build", "dev"));
        ws.poll("hello", WAIT);

        ws.sendText("not json");
        assertThat(ws.poll("error", WAIT).path("code").asString()).isEqualTo("INVALID_MESSAGE");
        ws.send(Map.of("t", "nope"));
        assertThat(ws.poll("error", WAIT).path("code").asString()).isEqualTo("INVALID_MESSAGE");
        ws.send(Map.of("t", "sub", "project", p, "type", "NOPE"));
        assertThat(ws.poll("error", WAIT).path("code").asString()).isEqualTo("INVALID_MESSAGE");
        ws.send(key("sub", p, ItemType.SCREEN, 5L)); // a top-level list has no parent
        assertThat(ws.poll("error", WAIT).path("code").asString()).isEqualTo("INVALID_MESSAGE");
        ws.send(key("sub", Long.MAX_VALUE, ItemType.SCREEN, null));
        assertThat(ws.poll("error", WAIT).path("code").asString()).isEqualTo("NOT_FOUND");
        ws.send(Map.of("t", "batch", "project", p, "batch", Map.of()));
        assertThat(ws.poll("error", WAIT).path("code").asString()).isEqualTo("INVALID_MESSAGE");
        barrier(ws);
        assertThat(ws.isClosed()).isFalse();
    }

    @Test
    void oversizedMessageClosesSocket() {
        TestWs ws = open(admin());
        ws.sendText("{\"t\":\"ping\",\"pad\":\"" + "x".repeat(8 * 1024 * 1024) + "\"}");
        assertThat(ws.awaitClose(WAIT)).isEqualTo(1009);
    }

    // ---- handshake and session

    @Test
    void handshakeWithoutSessionRejected() {
        assertThat(anon().wsHandshakeStatus(Map.of())).isEqualTo(401);
    }

    @Test
    void handshakeWhilePasswordMustChangeRejected() {
        String login = uniqueLogin();
        var tmp = createUserWithTempPassword(login, Role.BA);
        TestSession s = anon();
        assertThat(s.post("/api/auth/login", Map.of("login", login, "password", tmp.get("tempPassword"))).status()).isEqualTo(200);
        assertThat(s.wsHandshakeStatus(Map.of())).isEqualTo(403);
    }

    @Test
    void handshakeFromForeignOriginRejected() {
        TestSession s = admin();
        assertThat(s.wsHandshakeStatus(Map.of("Origin", "http://evil.example"))).isEqualTo(403);
        assertThat(s.wsHandshakeStatus(Map.of("Origin", "http://localhost:" + port))).isEqualTo(101);
    }

    @Test
    void logoutClosesSocketWith4401() {
        TestSession s = user(Role.VIEWER);
        String login = s.get("/api/auth/me").json().path("login").asString();
        for (int round = 0; round < 5; round++) { // Tomcat closes the same socket with 1008 right after our listener
            if (round > 0) assertThat(s.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
            TestWs ws = open(s);
            assertThat(s.post("/api/auth/logout", Map.of()).status()).isEqualTo(200);
            assertThat(ws.awaitClose(WAIT)).as("round %d", round).isEqualTo(4401);
            assertThat(s.wsHandshakeStatus(Map.of())).isEqualTo(401);
        }
    }

    @Test
    void sessionTimeoutClosesSocketWith4401() throws Exception {
        TestSession s = user(Role.VIEWER);
        TestWs ws = open(s);
        Context context = (Context) ((TomcatWebServer) server.getWebServer()).getTomcat().getHost().findChildren()[0];
        ManagerBase manager = (ManagerBase) context.getManager();
        Session http = manager.findSession(s.cookieValues().get("JSESSIONID"));
        http.setMaxInactiveInterval(1);
        Thread.sleep(1_200);
        manager.processExpires(); // what Tomcat's background thread does: expires idle sessions
        assertThat(ws.awaitClose(WAIT)).isEqualTo(4401);
        assertThat(s.wsHandshakeStatus(Map.of())).isEqualTo(401);
    }

    @Test
    void loginAgainClosesSocketsOfTheOldSessionId() {
        TestSession s = user(Role.VIEWER);
        String login = s.get("/api/auth/me").json().path("login").asString();
        TestWs ws = open(s);
        assertThat(s.post("/api/auth/login", Map.of("login", login, "password", PW)).status()).isEqualTo(200);
        assertThat(ws.awaitClose(WAIT)).isEqualTo(4401);
        open(s); // the rotated session still connects
    }

    @Test
    void deactivatedUserSocketClosesOnNextMessage() {
        TestSession s = user(Role.VIEWER);
        long id = idOf(s);
        TestWs ws = open(s);
        assertThat(admin().patch("/api/admin/users/" + id, Map.of("active", false)).status()).isEqualTo(200);
        ws.send(Map.of("t", "ping"));
        assertThat(ws.awaitClose(WAIT)).isEqualTo(4401);
        assertThat(s.wsHandshakeStatus(Map.of())).isEqualTo(401);
    }

    @Test
    void roleChangeAppliesToTheNextBatch() {
        long item = create(ItemType.SCREEN, null, "화면");
        TestSession s = user(Role.VIEWER);
        TestWs ws = open(s);
        ws.send(editBatch(op(), item, "뷰어"));
        assertThat(ws.poll("ack", WAIT).path("rejected").get(0).path("code").asString()).isEqualTo("FORBIDDEN");

        assertThat(admin().patch("/api/admin/users/" + idOf(s), Map.of("role", "ADMIN")).status()).isEqualTo(200);
        ws.send(editBatch(op(), item, "관리자"));
        assertThat(ws.poll("ack", WAIT).path("rejected").isEmpty()).isTrue();
        assertThat(items.get(item).name()).isEqualTo("관리자");
    }
}
