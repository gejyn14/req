package req.link;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import req.auth.Role;
import req.common.Josa;
import req.item.HistoryEntry;
import req.item.HistoryService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.support.TestResponse;
import req.support.TestSession;
import tools.jackson.databind.JsonNode;

/** F22: a link column's cell holds the other ends' codes, and an edit of it is the item's whole set of those links. */
@org.springframework.context.annotation.Import(LinkCellsTest.Events.class)
class LinkCellsTest extends LinkTestSupport {

    @Autowired LinkRepository repository;
    @Autowired LinkCells cells;
    @Autowired HistoryService history;
    @Autowired Events events;

    @Component
    static class Events {
        final List<LinksChangedEvent> seen = new ArrayList<>();

        @EventListener
        void on(LinksChangedEvent e) {
            synchronized (seen) {
                seen.add(e);
            }
        }

        List<LinksChangedEvent> of(long projectId) {
            synchronized (seen) {
                return seen.stream().filter(e -> e.projectId() == projectId).toList();
            }
        }
    }

    private static final String RELATED = "link:REQ_ITEM:in";

    @BeforeEach
    void init() {
        setUpProject();
    }

    private String code(long id) {
        return items.get(id).code();
    }

    private TestResponse paste(TestSession s, Map<?, ?>... cellsSent) {
        return s.post("/api/projects/" + project + "/link-cells", Map.of("cells", List.of(cellsSent)));
    }

    private static Map<String, Object> cell(long itemId, String column, String text) {
        return Map.of("itemId", itemId, "column", column, "text", text);
    }

    private List<Long> relatedOf(long itemId) {
        return jdbc.sql("select from_id from link where link_type = 'REQ_ITEM' and to_id = ? order by from_id").param(itemId).query(Long.class).list();
    }

    private static List<String> codes(JsonNode list) {
        List<String> out = new ArrayList<>();
        list.forEach(n -> out.add(n.isString() ? n.asString() : n.path("code").asString()));
        return out;
    }

    @Test
    void aPastedCodeListLinksWhatItNamesAndUnlinksWhatItLeavesOut() {
        long scr = item(ItemType.SCREEN), ba1 = item(ItemType.BA_REQ), ba2 = item(ItemType.BA_REQ), ba3 = item(ItemType.BA_REQ);
        raw(LinkType.REQ_ITEM, ba1, scr);
        raw(LinkType.REQ_ITEM, ba2, scr);

        TestResponse r = paste(admin(), cell(scr, RELATED, code(ba2) + ", " + code(ba3)));

        assertThat(r.status()).as(new String(r.body())).isEqualTo(200);
        assertThat(relatedOf(scr)).containsExactly(ba2, ba3);
        JsonNode c = r.json().path("cells").get(0);
        assertThat(codes(c.path("added"))).containsExactly(code(ba3));
        assertThat(codes(c.path("removed"))).containsExactly(code(ba1));
        assertThat(codes(c.path("codes"))).containsExactly(code(ba2), code(ba3));
        assertThat(c.path("error").isNull()).isTrue();
        JsonNode changed = r.json().path("links");
        assertThat(changed.path("added").size()).isEqualTo(1);
        assertThat(changed.path("removed").size()).isEqualTo(1);
    }

    @Test
    void separatorsAreCommasSemicolonsLineBreaksAndSpaces_andARepeatCountsOnce() {
        assertThat(LinkCells.parse(" A,B;C\nD  E\tF\r\nG，H、A ,, ")).containsExactly("A", "B", "C", "D", "E", "F", "G", "H");
        assertThat(LinkCells.parse("")).isEmpty();
        assertThat(LinkCells.parse(null)).isEmpty();

        long scr = item(ItemType.SCREEN), ba1 = item(ItemType.BA_REQ), ba2 = item(ItemType.BA_REQ);
        TestResponse r = paste(admin(), cell(scr, RELATED, code(ba1) + ";\n" + code(ba2) + " " + code(ba1)));
        assertThat(r.status()).isEqualTo(200);
        assertThat(relatedOf(scr)).containsExactly(ba1, ba2);
    }

    @Test
    void aTypoChangesNothingInItsCell_andSaysWhy() {
        long scr = item(ItemType.SCREEN), kept = item(ItemType.BA_REQ), other = item(ItemType.BA_REQ);
        raw(LinkType.REQ_ITEM, kept, scr);
        long scr2 = item(ItemType.SCREEN);

        TestResponse r = paste(admin(), cell(scr, RELATED, "REQ-H-09999, " + code(other)), cell(scr2, RELATED, code(other)));

        assertThat(r.status()).isEqualTo(200);
        JsonNode bad = r.json().path("cells").get(0);
        assertThat(bad.path("error").path("message").asString()).isEqualTo("REQ-H-09999는 이 프로젝트에 없습니다.");
        assertThat(bad.path("added").size() + bad.path("removed").size()).isZero();
        assertThat(relatedOf(scr)).as("the link it meant to keep is kept").containsExactly(kept);
        assertThat(relatedOf(scr2)).as("the other cell goes in").containsExactly(other);
    }

    @Test
    void codesOfAnotherProject_deletedItems_andTheWrongTypeAreRefused() {
        long scr = item(ItemType.SCREEN);
        long otherProject = projects.createProject("L" + UUID.randomUUID().toString().substring(0, 8), "다른", null);
        long foreign = item(otherProject, ItemType.BA_REQ);
        long ba = item(ItemType.BA_REQ);
        jdbc.sql("update item set code = ? where id = ?").param("REQ-B-79999").param(foreign).update();
        long gone = item(ItemType.BA_REQ);
        delete(gone);
        long pgm = item(ItemType.PROGRAM);

        JsonNode r = paste(admin(), cell(scr, RELATED, "REQ-B-79999"), cell(scr, RELATED, code(gone)), cell(scr, RELATED, code(pgm)),
                cell(pgm, "link:USES:out", code(pgm))).json().path("cells");

        assertThat(r.get(0).path("error").path("message").asString()).isEqualTo("REQ-B-79999는 이 프로젝트에 없습니다.");
        assertThat(r.get(1).path("error").path("message").asString()).isEqualTo(Josa.topic(code(gone)) + " 삭제된 항목입니다.");
        assertThat(r.get(2).path("error").path("message").asString())
                .isEqualTo(Josa.topic(code(pgm)) + " 프로그램입니다. 관련 요구사항에는 BA 요구사항, IT 요건만 넣을 수 있습니다.");
        assertThat(r.get(3).path("error").path("message").asString()).isEqualTo("자기 자신과는 연결할 수 없습니다.");
        assertThat(relatedOf(scr)).isEmpty();
        assertThat(ba).isPositive();
    }

    @Test
    void anEmptyCellUnlinksEveryLinkOfItsColumnOnly() {
        long scr = item(ItemType.SCREEN), ba = item(ItemType.BA_REQ), pgm = item(ItemType.PROGRAM);
        raw(LinkType.REQ_ITEM, ba, scr);
        long uses = raw(LinkType.USES, scr, pgm);

        JsonNode c = paste(admin(), cell(scr, RELATED, "  ")).json().path("cells").get(0);

        assertThat(codes(c.path("removed"))).containsExactly(code(ba));
        assertThat(relatedOf(scr)).isEmpty();
        assertThat(repository.find(uses)).as("another column's link stays").isPresent();
    }

    @Test
    void aBusinessUserCannotRemoveALinkSomeoneElseMade_soTheCellChangesNothing() {
        TestSession biz = loginFresh(uniqueLogin(), Role.BUSINESS);
        long req = biz.post("/api/projects/" + project + "/batch", Map.of("creates", List.of(Map.of("type", "BIZ_REQ", "values",
                Map.of("name", "현업 요구사항"))))).json().path("createdIds").get(0).asLong();
        long theirs = item(ItemType.BA_REQ), mine = item(ItemType.BA_REQ);
        long link = raw(LinkType.REFINES, req, theirs);

        JsonNode c = paste(biz, cell(req, "link:REFINES:out", code(mine))).json().path("cells").get(0);

        assertThat(c.path("error").path("message").asString()).isEqualTo(code(theirs) + " 연결은 다른 사람이 만들어 지울 수 없습니다. 이 업무의 BA에게 부탁하세요.");
        assertThat(repository.find(link)).isPresent();
        assertThat(jdbc.sql("select count(*) from link where from_id = ?").param(req).query(Long.class).single()).isEqualTo(1);

        TestSession viewer = user(Role.VIEWER);
        JsonNode v = paste(viewer, cell(req, "link:REFINES:out", "")).json().path("cells").get(0);
        assertThat(v.path("error").path("code").asString()).isEqualTo("FORBIDDEN");
        assertThat(repository.find(link)).isPresent();
    }

    @Test
    void aGoalTakesAtMostOneGoal_andAMoveWithinOnePasteGoesThrough() {
        long g1 = item(ItemType.GOAL), g2 = item(ItemType.GOAL), req = item(ItemType.BIZ_REQ);
        raw(LinkType.GOAL_REQ, g1, req);

        JsonNode two = paste(admin(), cell(req, "link:GOAL_REQ:in", code(g1) + ", " + code(g2))).json().path("cells").get(0);
        assertThat(two.path("error").path("message").asString()).isEqualTo("RFP 요구사항은 하나만 둘 수 있습니다.");

        JsonNode taken = paste(admin(), cell(g2, "link:GOAL_REQ:out", code(req))).json().path("cells").get(0);
        assertThat(taken.path("error").path("message").asString()).isEqualTo(code(req) + "에는 이미 RFP 요구사항이 있습니다: " + code(g1) + ".");

        JsonNode moved = paste(admin(), cell(req, "link:GOAL_REQ:in", code(g2))).json().path("cells").get(0);
        assertThat(moved.path("error").isNull()).isTrue();
        assertThat(jdbc.sql("select from_id from link where link_type = 'GOAL_REQ' and to_id = ?").param(req).query(Long.class).list()).containsExactly(g2);
    }

    @Test
    void anErdRelationCellHoldsBothDirections() {
        long a = item(ItemType.ENTITY), b = item(ItemType.ENTITY), c = item(ItemType.ENTITY);
        raw(LinkType.ERD_REL, b, a);

        JsonNode r = paste(admin(), cell(a, "link:ERD_REL:out", code(b) + ", " + code(c)), cell(c, "link:ERD_REL:out", code(a))).json().path("cells");

        assertThat(r.get(0).path("added").size()).isEqualTo(1);
        assertThat(r.get(0).path("removed").size()).isZero();
        assertThat(r.get(1).path("added").size()).as("the link the first cell made").isZero();
        assertThat(jdbc.sql("select count(*) from link where link_type = 'ERD_REL' and project_id = ?").param(project).query(Long.class).single()).isEqualTo(2);
    }

    @Test
    void anAmbiguousChildCodeKeepsTheOneLinkedAndIsRefusedOtherwise() {
        long t1 = item(ItemType.TABLE), t2 = item(ItemType.TABLE), ba = item(ItemType.BA_REQ);
        long c1 = child(ItemType.TABLE_COLUMN, t1, "CUST_ID"), c2 = child(ItemType.TABLE_COLUMN, t2, "CUST_ID");
        raw(LinkType.REQ_ITEM, ba, c1);

        JsonNode same = paste(admin(), cell(ba, "link:REQ_ITEM:out", "CUST_ID")).json().path("cells").get(0);
        assertThat(same.path("error").isNull()).isTrue();
        assertThat(same.path("added").size() + same.path("removed").size()).as("a round trip of the exported cell").isZero();

        long ba2 = item(ItemType.BA_REQ);
        JsonNode fresh = paste(admin(), cell(ba2, "link:REQ_ITEM:out", "CUST_ID")).json().path("cells").get(0);
        assertThat(fresh.path("error").path("message").asString()).isEqualTo("CUST_ID는 여러 항목의 코드입니다. 연결 탭에서 고르세요.");
        assertThat(c2).isPositive();
    }

    @Test
    void writesGoThroughTheLinkService_oneHistoryBatchAndOneEvent() {
        long scr = item(ItemType.SCREEN), ba1 = item(ItemType.BA_REQ), ba2 = item(ItemType.BA_REQ);
        raw(LinkType.REQ_ITEM, ba1, scr);
        int before = events.of(project).size();

        paste(admin(), cell(scr, RELATED, code(ba2)));

        assertThat(events.of(project)).hasSize(before + 1);
        LinksChangedEvent e = events.of(project).getLast();
        assertThat(e.added()).extracting(LinkView::fromId).containsExactly(ba2);
        assertThat(e.removed()).extracting(LinkView::fromId).containsExactly(ba1);
        List<HistoryEntry> h = history.list(scr);
        assertThat(h).filteredOn(x -> "link.REQ_ITEM".equals(x.field())).hasSize(2);
        assertThat(h.stream().filter(x -> "link.REQ_ITEM".equals(x.field())).map(HistoryEntry::batchId).distinct()).hasSize(1);
    }

    @Test
    void aPlanWritesNothing_andARestoreAddsBackByIdWithoutRemoving() {
        long scr = item(ItemType.SCREEN), ba1 = item(ItemType.BA_REQ), ba2 = item(ItemType.BA_REQ);
        raw(LinkType.REQ_ITEM, ba1, scr);

        List<LinkCells.Diff> plan = cells.plan(admin, project, List.of(new LinkCells.Cell(scr, null, RELATED, code(ba2))));
        assertThat(plan.get(0).added()).extracting(l -> l.id()).containsExactly(ba2);
        assertThat(plan.get(0).removed()).extracting(l -> l.id()).containsExactly(ba1);
        assertThat(relatedOf(scr)).containsExactly(ba1);

        paste(admin(), cell(scr, RELATED, code(ba2)));
        TestResponse back = admin().post("/api/projects/" + project + "/link-cells/restore",
                Map.of("cells", List.of(Map.of("itemId", scr, "column", RELATED, "ids", List.of(ba1)))));
        assertThat(back.status()).as(new String(back.body())).isEqualTo(200);
        assertThat(relatedOf(scr)).containsExactly(ba1, ba2);
    }

    @Test
    void aNewItemOfAnImportPlansAddsOnly() {
        long ba = item(ItemType.BA_REQ);
        List<LinkCells.Diff> plan = cells.plan(admin, project, List.of(new LinkCells.Cell(null, ItemType.SCREEN, RELATED, code(ba) + ", REQ-B-99999")));
        assertThat(plan.get(0).refusal().message()).isEqualTo("REQ-B-99999는 이 프로젝트에 없습니다.");
        plan = cells.plan(admin, project, List.of(new LinkCells.Cell(null, ItemType.SCREEN, RELATED, code(ba))));
        assertThat(plan.get(0).added()).extracting(l -> l.id()).containsExactly(ba);
    }

    @Test
    void aColumnTheListDoesNotHaveIsABadRequest() {
        long scr = item(ItemType.SCREEN);
        assertThat(paste(admin(), cell(scr, "link:REFINES:in", "x")).status()).isEqualTo(400);
        assertThat(paste(admin(), cell(scr, "fields.x", "x")).status()).isEqualTo(400);
    }

    private long child(ItemType type, long parent, String code) {
        var r = items.apply(admin, project, new req.item.Batch(List.of(new req.item.NewItem(type, parent, null, Map.of("name", "c", "code", code))),
                List.of(), List.of(), List.of(), List.of()));
        if (!r.rejected().isEmpty()) throw new IllegalStateException(r.rejected().toString());
        return r.createdIds().get(0);
    }
}
