package req.link;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import req.auth.Role;
import req.common.ApiException;
import req.item.HistoryEntry;
import req.item.HistoryService;
import req.item.ItemDto;
import req.item.ItemLabel;
import req.meta.ItemType;
import req.meta.LinkType;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

@org.springframework.context.annotation.Import(LinkServiceTest.Recorder.class)
class LinkServiceTest extends LinkTestSupport {

    @Autowired HistoryService history;
    @Autowired Recorder recorder;
    @Autowired LinkRepository repository;
    @Autowired org.springframework.transaction.PlatformTransactionManager txm;

    @Component
    static class Recorder {
        final List<LinksChangedEvent> events = new ArrayList<>();

        @EventListener
        void on(LinksChangedEvent e) {
            synchronized (events) {
                events.add(e);
            }
        }

        List<LinksChangedEvent> of(long projectId) {
            synchronized (events) {
                return events.stream().filter(e -> e.projectId() == projectId).toList();
            }
        }
    }

    @BeforeEach
    void init() {
        setUpProject();
    }

    private ApiException failure(Runnable r) {
        try {
            r.run();
        } catch (ApiException e) {
            return e;
        }
        throw new AssertionError("expected ApiException");
    }

    private void expect(Runnable r, int status, String code) {
        ApiException e = failure(r);
        assertThat(e.status().value()).isEqualTo(status);
        assertThat(e.code()).isEqualTo(code);
    }

    @Test
    void rulesEnforced() {
        long ba = item(ItemType.BA_REQ), biz = item(ItemType.BIZ_REQ), scr = item(ItemType.SCREEN), tbl = item(ItemType.TABLE);
        long pgm = item(ItemType.PROGRAM), pgm2 = item(ItemType.PROGRAM);
        expect(() -> links.add(admin, LinkType.REFINES, ba, biz, Map.of()), 400, "LINK_TYPE_MISMATCH");
        expect(() -> links.add(admin, LinkType.USES, scr, tbl, Map.of()), 400, "LINK_TYPE_MISMATCH");
        expect(() -> links.add(admin, LinkType.USES, pgm, pgm, Map.of()), 400, "LINK_TYPE_MISMATCH");
        expect(() -> links.add(admin, LinkType.USES, pgm, tbl, Map.of("crud", "CRX")), 400, "INVALID_ATTR");
        expect(() -> links.add(admin, LinkType.USES, pgm, tbl, Map.of("crud", "")), 400, "INVALID_ATTR");
        expect(() -> links.add(admin, LinkType.USES, pgm, tbl, Map.of("other", "x")), 400, "INVALID_ATTR");
        // crud only on PROGRAM -> TABLE
        expect(() -> links.add(admin, LinkType.USES, pgm, pgm2, Map.of("crud", "R")), 400, "INVALID_ATTR");
        expect(() -> links.add(admin, LinkType.USES, scr, pgm, Map.of("crud", "R")), 400, "INVALID_ATTR");
        // normalised
        LinkView v = links.add(admin, LinkType.USES, pgm, tbl, Map.of("crud", "rc"));
        assertThat(v.attrs()).containsEntry("crud", "CR");
        assertThat(v.fromId()).isEqualTo(pgm);
        assertThat(v.toId()).isEqualTo(tbl);
        // duplicates
        expect(() -> links.add(admin, LinkType.USES, pgm, tbl, Map.of()), 409, "DUPLICATE_LINK");
        // ERD attrs
        long e1 = item(ItemType.ENTITY), e2 = item(ItemType.ENTITY);
        expect(() -> links.add(admin, LinkType.ERD_REL, e1, e2, Map.of("cardinality", "2:2")), 400, "INVALID_ATTR");
        expect(() -> links.add(admin, LinkType.ERD_REL, e1, e2, Map.of("label", "x".repeat(101))), 400, "INVALID_ATTR");
        LinkView rel = links.add(admin, LinkType.ERD_REL, e1, e2, Map.of("cardinality", "1:N", "label", "소유"));
        assertThat(rel.attrs()).containsEntry("cardinality", "1:N").containsEntry("label", "소유");
        expect(() -> links.add(admin, LinkType.ERD_REL, e2, e1, Map.of()), 409, "DUPLICATE_LINK");
        // attrs only on their type
        expect(() -> links.add(admin, LinkType.REFINES, biz, ba, Map.of("label", "x")), 400, "INVALID_ATTR");
        // missing, deleted and cross-project endpoints
        expect(() -> links.add(admin, LinkType.REFINES, biz, 999_999_999L, Map.of()), 404, "NOT_FOUND");
        long gone = item(ItemType.BA_REQ);
        delete(gone);
        expect(() -> links.add(admin, LinkType.REFINES, biz, gone, Map.of()), 404, "NOT_FOUND");
        long otherProject = projects.createProject("L" + java.util.UUID.randomUUID().toString().substring(0, 8), "다른", null);
        long foreign = item(otherProject, ItemType.BA_REQ);
        expect(() -> links.add(admin, LinkType.REFINES, biz, foreign, Map.of()), 400, "LINK_TYPE_MISMATCH");
    }

    @Test
    void goalCardinality() {
        long g1 = item(ItemType.GOAL), g2 = item(ItemType.GOAL), biz = item(ItemType.BIZ_REQ);
        links.add(admin, LinkType.GOAL_REQ, g1, biz, Map.of());
        expect(() -> links.add(admin, LinkType.GOAL_REQ, g2, biz, Map.of()), 409, "CARDINALITY");
    }

    @Test
    void concurrentGoalAddsLeaveOneLink() throws Exception {
        for (int round = 0; round < 5; round++) {
            long biz = item(ItemType.BIZ_REQ);
            long[] goals = {item(ItemType.GOAL), item(ItemType.GOAL)};
            CountDownLatch start = new CountDownLatch(1);
            ExecutorService pool = Executors.newFixedThreadPool(2);
            try {
                List<Future<String>> runs = new ArrayList<>();
                for (long g : goals) {
                    runs.add(pool.submit(() -> {
                        start.await();
                        try {
                            links.add(admin, LinkType.GOAL_REQ, g, biz, Map.of());
                            return "OK";
                        } catch (ApiException e) {
                            return e.code();
                        }
                    }));
                }
                start.countDown();
                List<String> out = new ArrayList<>();
                for (Future<String> f : runs) out.add(f.get(30, TimeUnit.SECONDS));
                assertThat(out).containsExactlyInAnyOrder("OK", "CARDINALITY");
            } finally {
                pool.shutdownNow();
            }
            assertThat(jdbc.sql("select count(*) from link where link_type = 'GOAL_REQ' and to_id = ?").param(biz).query(Long.class).single())
                    .isEqualTo(1L);
        }
    }

    @Test
    void historyOnBothEnds() {
        long ba = item(ItemType.BA_REQ), scr = item(ItemType.SCREEN);
        ItemDto before = items.get(scr);
        LinkView v = links.add(admin, LinkType.REQ_ITEM, ba, scr, Map.of());
        for (long id : new long[] {ba, scr}) {
            HistoryEntry h = history.list(id).stream().filter(x -> "link.REQ_ITEM".equals(x.field())).findFirst().orElseThrow();
            assertThat(h.op()).isEqualTo("UPDATE");
            assertThat(h.oldValue()).isNull();
            long other = id == ba ? scr : ba;
            assertThat(h.newValue()).isEqualTo(Map.of("id", (int) other, "code", items.get(other).code()));
        }
        // links do not change item fields or version
        assertThat(items.get(scr).version()).isEqualTo(before.version());
        var rows = jdbc.sql("select distinct batch_id from item_history where field = 'link.REQ_ITEM' and item_id in (?, ?)")
                .param(ba).param(scr).query(java.util.UUID.class).list();
        assertThat(rows).hasSize(1);

        links.remove(admin, v.id());
        HistoryEntry removed = history.list(scr).stream().filter(x -> "link.REQ_ITEM".equals(x.field())).reduce((a, b) -> b).orElseThrow();
        assertThat(removed.newValue()).isNull();
        assertThat(removed.oldValue()).isEqualTo(Map.of("id", (int) ba, "code", items.get(ba).code()));
        assertThat(links.forItem(scr).links()).isEmpty();
    }

    @Test
    void asOfWorksAcrossALinkAdd() {
        long scr = item(ItemType.SCREEN), ba = item(ItemType.BA_REQ);
        Instant t0 = clock.instant();
        clock.advance(Duration.ofSeconds(10));
        items.apply(admin, project, new req.item.Batch(List.of(), List.of(new req.item.FieldEdit(scr, "name", "새이름")), List.of(), List.of(),
                List.of()));
        clock.advance(Duration.ofSeconds(10));
        Instant tMid = clock.instant();
        clock.advance(Duration.ofSeconds(10));
        links.add(admin, LinkType.REQ_ITEM, ba, scr, Map.of());
        ItemDto cur = items.get(scr);
        ItemDto atMid = history.asOf(scr, tMid);
        assertThat(atMid.name()).isEqualTo("새이름");
        assertThat(atMid.version()).isEqualTo(cur.version());
        assertThat(atMid.updatedAt()).isEqualTo(cur.updatedAt());
        ItemDto atStart = history.asOf(scr, t0.plusMillis(1));
        assertThat(atStart.name()).isEqualTo("n");
        assertThat(atStart.version()).isEqualTo(1);
        assertThat(history.asOf(scr, clock.instant())).isEqualTo(cur);
    }

    @Test
    void deletedEndpointHiddenFromList() {
        long scr = item(ItemType.SCREEN), pgm = item(ItemType.PROGRAM);
        LinkView v = links.add(admin, LinkType.USES, scr, pgm, Map.of());
        assertThat(links.forList(project, ItemType.SCREEN).links()).extracting(LinkView::id).containsExactly(v.id());
        assertThat(links.forList(project, ItemType.PROGRAM).links()).extracting(LinkView::id).containsExactly(v.id());
        assertThat(links.forList(project, ItemType.TABLE).links()).isEmpty();
        delete(pgm);
        assertThat(links.forList(project, ItemType.SCREEN)).isEqualTo(new LinkSet(List.of(), List.of()));
        assertThat(links.forItem(scr)).isEqualTo(new LinkSet(List.of(), List.of()));
        restore(pgm);
        assertThat(links.forList(project, ItemType.SCREEN).links()).extracting(LinkView::id).containsExactly(v.id());
        assertThat(links.forItem(pgm).links()).extracting(LinkView::id).containsExactly(v.id());
    }

    @Test
    void sameTypeLinkAppearsOnceAndUsesIndexes() {
        long a = item(ItemType.PROGRAM), b = item(ItemType.PROGRAM);
        LinkView v = links.add(admin, LinkType.USES, a, b, Map.of());
        LinkSet list = links.forList(project, ItemType.PROGRAM);
        assertThat(list.links()).extracting(LinkView::id).containsExactly(v.id());
        assertThat(list.ends()).extracting(ItemLabel::id).containsExactlyInAnyOrder(a, b);
        // plan with seqscans off: both branches must be able to use the link indexes
        String plan = jdbc.sql("select 1").query(Integer.class).single() == 1 ? explain() : "";
        System.out.println("FORLIST PLAN\n" + plan);
        assertThat(plan).contains("link_from").contains("link_to");
    }

    private String explain() {
        return new org.springframework.transaction.support.TransactionTemplate(txm).execute(st -> {
            jdbc.sql("set local enable_seqscan = off").update();
            return String.join("\n", repository.explainForList(project, ItemType.PROGRAM));
        });
    }

    @Test
    void attrsChangeWritesHistoryOnBothEnds() {
        long p1 = item(ItemType.PROGRAM), t1 = item(ItemType.TABLE);
        LinkView v = links.add(admin, LinkType.USES, p1, t1, Map.of("crud", "R"));
        Instant before = clock.instant();
        clock.advance(Duration.ofSeconds(5));
        long version = items.get(p1).version();
        links.updateAttrs(admin, v.id(), Map.of("crud", "ru"));
        for (long id : new long[] {p1, t1}) {
            HistoryEntry h = history.list(id).stream().filter(x -> "link.USES".equals(x.field())).reduce((x, y) -> y).orElseThrow();
            long other = id == p1 ? t1 : p1;
            assertThat(h.op()).isEqualTo("UPDATE");
            assertThat(h.oldValue()).isEqualTo(Map.of("id", (int) other, "code", items.get(other).code(), "attrs", Map.of("crud", "R")));
            assertThat(h.newValue()).isEqualTo(Map.of("id", (int) other, "code", items.get(other).code(), "attrs", Map.of("crud", "RU")));
        }
        var batches = jdbc.sql("select distinct batch_id from item_history where field = 'link.USES' and changed_at > ? and item_id in (?, ?)")
                .param(java.sql.Timestamp.from(before)).param(p1).param(t1).query(java.util.UUID.class).list();
        assertThat(batches).hasSize(1);
        assertThat(items.get(p1).version()).isEqualTo(version);
        assertThat(history.asOf(p1, before)).isEqualTo(items.get(p1));
    }

    @Test
    void listPayloadIncludesLinks() {
        long scr = item(ItemType.SCREEN), pgm = item(ItemType.PROGRAM), ba = item(ItemType.BA_REQ);
        LinkView uses = links.add(admin, LinkType.USES, scr, pgm, Map.of());
        LinkView reqItem = links.add(admin, LinkType.REQ_ITEM, ba, scr, Map.of());
        TestResponse r = admin().get("/api/projects/" + project + "/items?type=SCREEN");
        assertThat(r.status()).isEqualTo(200);
        var ids = new ArrayList<Long>();
        r.json().path("links").forEach(n -> ids.add(n.path("id").asLong()));
        assertThat(ids).containsExactlyInAnyOrder(uses.id(), reqItem.id());
        // The screen is an end of both links and comes once among the ends, with its code and name.
        var ends = new ArrayList<Long>();
        r.json().path("ends").forEach(n -> ends.add(n.path("id").asLong()));
        assertThat(ends).containsExactlyInAnyOrder(scr, pgm, ba);
        r.json().path("ends").forEach(n -> {
            if (n.path("id").asLong() != scr) return;
            assertThat(n.path("code").asString()).isEqualTo(items.get(scr).code());
            assertThat(n.path("type").asString()).isEqualTo("SCREEN");
        });
        assertThat(r.json().path("links").get(0).has("fromId")).isTrue();
    }

    @Test
    void restApiAndPermissions() {
        long ba = item(ItemType.BA_REQ), scr = item(ItemType.SCREEN);
        TestSession admin = admin();
        TestResponse created = admin.post("/api/links", Map.of("type", "REQ_ITEM", "fromId", ba, "toId", scr));
        assertThat(created.status()).isEqualTo(200);
        long id = created.json().path("id").asLong();
        assertThat(admin.post("/api/links", Map.of("type", "REQ_ITEM", "fromId", ba, "toId", scr)).status()).isEqualTo(409);
        assertThat(admin.post("/api/links", Map.of("type", "BOGUS", "fromId", ba, "toId", scr)).status()).isEqualTo(400);

        TestSession viewer = user(Role.VIEWER);
        JsonNode own = viewer.get("/api/items/" + scr + "/links").json();
        assertThat(own.path("links").size()).isEqualTo(1);
        assertThat(own.path("ends").size()).isEqualTo(2);
        assertThat(viewer.get("/api/items/" + scr + "/trace").status()).isEqualTo(200);
        assertThat(viewer.post("/api/links", Map.of("type", "TESTS", "fromId", scr, "toId", item(ItemType.UNIT_TEST))).status())
                .isEqualTo(403);
        assertThat(viewer.delete("/api/links/" + id, null).status()).isEqualTo(403);
        assertThat(viewer.patch("/api/links/" + id, Map.of("attrs", Map.of())).status()).isEqualTo(403);

        long pgm = item(ItemType.PROGRAM), tbl = item(ItemType.TABLE);
        long uses = admin.post("/api/links", Map.of("type", "USES", "fromId", pgm, "toId", tbl)).json().path("id").asLong();
        TestResponse patched = admin.patch("/api/links/" + uses, Map.of("attrs", Map.of("crud", "du")));
        assertThat(patched.status()).isEqualTo(200);
        assertThat(patched.json().path("attrs").path("crud").asString()).isEqualTo("UD");
        assertThat(admin.patch("/api/links/" + uses, Map.of("attrs", Map.of("crud", "Z"))).status()).isEqualTo(400);

        assertThat(admin.delete("/api/links/" + id, null).status()).isEqualTo(200);
        assertThat(admin.delete("/api/links/" + id, null).status()).isEqualTo(404);
        assertThat(admin.get("/api/items/999999999/links").status()).isEqualTo(404);
    }

    @Test
    void aBusinessUserRemovesOnlyTheLinksTheyMade_andIsToldWhichTheyAre() {
        String login = uniqueLogin();
        TestSession biz = loginFresh(login, Role.BUSINESS);
        TestResponse made = biz.post("/api/projects/" + project + "/batch", Map.of("creates", List.of(Map.of("type", "BIZ_REQ", "values",
                Map.of("name", "현업 요구사항", "fields.content", "내용")))));
        assertThat(made.status()).isEqualTo(200);
        long req = made.json().path("createdIds").get(0).asLong();
        long ba = item(ItemType.BA_REQ), goal = item(ItemType.GOAL);
        long theirs = raw(LinkType.REFINES, req, ba);
        TestResponse own = biz.post("/api/links", Map.of("type", "GOAL_REQ", "fromId", goal, "toId", req));
        assertThat(own.status()).isEqualTo(200);
        long mine = own.json().path("id").asLong();

        assertThat(biz.get("/api/items/" + req + "/links/mine").json().path("ids").toString()).isEqualTo("[" + mine + "]");
        TestResponse refused = biz.delete("/api/links/" + theirs, null);
        assertThat(refused.status()).isEqualTo(403);
        assertThat(refused.json().path("message").asString()).isEqualTo("다른 사람이 만든 연결은 지울 수 없습니다. 이 업무의 BA에게 부탁하세요.");
        assertThat(repository.find(theirs)).isPresent();
        assertThat(biz.delete("/api/links/" + mine, null).status()).isEqualTo(200);

        TestSession analyst = user(Role.BA);
        assertThat(analyst.get("/api/items/" + req + "/links/mine").json().path("ids").size()).isZero();
        assertThat(admin().delete("/api/links/" + theirs, null).status()).as("BA and ADMIN keep today's rule").isEqualTo(200);
    }

    @Test
    void eventsPublishedAfterCommit() {
        long pgm = item(ItemType.PROGRAM), tbl = item(ItemType.TABLE);
        LinkView v = links.add(admin, LinkType.USES, pgm, tbl, Map.of());
        LinkView upd = links.updateAttrs(admin, v.id(), Map.of("crud", "R"));
        links.remove(admin, v.id());
        var ev = recorder.of(project);
        assertThat(ev).hasSize(3);
        assertThat(ev.get(0).added()).extracting(LinkView::id).containsExactly(v.id());
        assertThat(ev.get(1).added().get(0).attrs()).isEqualTo(upd.attrs());
        assertThat(ev.get(2).removed()).extracting(LinkView::id).containsExactly(v.id());
        assertThat(ev.get(2).added()).isEmpty();
        // a rejected add publishes nothing
        expectFail(() -> links.add(admin, LinkType.USES, tbl, pgm, Map.of()));
        assertThat(recorder.of(project)).hasSize(3);
    }

    private void expectFail(Runnable r) {
        assertThatThrownBy(r::run).isInstanceOf(ApiException.class);
    }
}
