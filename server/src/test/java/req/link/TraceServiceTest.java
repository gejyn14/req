package req.link;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.item.Batch;
import req.item.NewItem;
import req.meta.ItemType;
import req.meta.LinkType;

class TraceServiceTest extends LinkTestSupport {

    @Autowired TraceService traces;

    long goal, biz, ba, s1, s2, p1, p2, t1, ut1, e1, e2;

    @BeforeEach
    void init() {
        setUpProject();
        goal = item(ItemType.GOAL);
        biz = item(ItemType.BIZ_REQ);
        ba = item(ItemType.BA_REQ);
        s1 = item(ItemType.SCREEN);
        s2 = item(ItemType.SCREEN);
        p1 = item(ItemType.PROGRAM);
        p2 = item(ItemType.PROGRAM);
        t1 = item(ItemType.TABLE);
        ut1 = item(ItemType.UNIT_TEST);
        e1 = item(ItemType.ENTITY);
        e2 = item(ItemType.ENTITY);
        raw(LinkType.GOAL_REQ, goal, biz);
        raw(LinkType.REFINES, biz, ba);
        raw(LinkType.REQ_ITEM, ba, s1);
        raw(LinkType.USES, s1, p1);
        raw(LinkType.USES, p1, t1, "{\"crud\":\"R\"}");
        raw(LinkType.TESTS, p1, ut1);
        raw(LinkType.USES, s2, p1);
        raw(LinkType.USES, p1, p2);
        raw(LinkType.USES, p2, p1);
        raw(LinkType.ERD_REL, e1, e2);
    }

    private TraceNode child(List<TraceNode> nodes, long id) {
        return nodes.stream().filter(n -> n.item().id() == id).findFirst().orElseThrow(() -> new AssertionError("no node " + id));
    }

    private void collect(List<TraceNode> nodes, List<Long> out) {
        for (TraceNode n : nodes) {
            out.add(n.item().id());
            collect(n.children(), out);
        }
    }

    private List<Long> all(List<TraceNode> nodes) {
        var out = new ArrayList<Long>();
        collect(nodes, out);
        return out;
    }

    @Test
    void walksUpAndDown() {
        Trace t = traces.trace(s1, 0);
        assertThat(t.root().id()).isEqualTo(s1);
        assertThat(t.truncated()).isFalse();
        assertThat(t.upstream()).hasSize(1);
        TraceNode up = t.upstream().get(0);
        assertThat(up.item().id()).isEqualTo(ba);
        assertThat(up.via()).isEqualTo(LinkType.REQ_ITEM);
        assertThat(up.children()).hasSize(1);
        assertThat(up.children().get(0).item().id()).isEqualTo(biz);
        assertThat(up.children().get(0).children().get(0).item().id()).isEqualTo(goal);
        assertThat(up.children().get(0).children().get(0).children()).isEmpty();

        assertThat(t.downstream()).hasSize(1);
        TraceNode pn = t.downstream().get(0);
        assertThat(pn.item().id()).isEqualTo(p1);
        // by item type order (PROGRAM, TABLE, UNIT_TEST)
        assertThat(pn.children()).extracting(n -> n.item().id()).containsExactly(p2, t1, ut1);
        assertThat(child(pn.children(), t1).attrs()).containsEntry("crud", "R");
        assertThat(child(pn.children(), t1).via()).isEqualTo(LinkType.USES);
        assertThat(child(pn.children(), ut1).via()).isEqualTo(LinkType.TESTS);
        assertThat(child(pn.children(), p2).children()).isEmpty(); // P1 cut by the visited set
    }

    @Test
    void neverWalksToSiblings() {
        Trace t = traces.trace(s1, 0);
        assertThat(all(t.upstream())).doesNotContain(s2);
        assertThat(all(t.downstream())).doesNotContain(s2);
    }

    @Test
    void fromTableUpstreamReachesRequirement() {
        Trace t = traces.trace(t1, 0);
        assertThat(t.downstream()).isEmpty();
        TraceNode pn = t.upstream().get(0);
        assertThat(pn.item().id()).isEqualTo(p1);
        assertThat(pn.children()).extracting(n -> n.item().id()).contains(s1, s2, p2);
        TraceNode scr = child(pn.children(), s1);
        assertThat(scr.children().get(0).item().id()).isEqualTo(ba);
        assertThat(scr.children().get(0).children().get(0).item().id()).isEqualTo(biz);
        assertThat(scr.children().get(0).children().get(0).children().get(0).item().id()).isEqualTo(goal);
        assertThat(child(pn.children(), s2).children()).isEmpty();
    }

    @Test
    void lateralOnlyDepthOne() {
        for (long root : new long[] {e1, e2}) {
            Trace t = traces.trace(root, 0);
            long other = root == e1 ? e2 : e1;
            assertThat(t.upstream()).isEmpty();
            assertThat(t.downstream()).hasSize(1);
            assertThat(t.downstream().get(0).item().id()).isEqualTo(other);
            assertThat(t.downstream().get(0).via()).isEqualTo(LinkType.ERD_REL);
            assertThat(t.downstream().get(0).children()).isEmpty();
        }
        // not followed from the middle of a chain: a table related to another table
        long ta = item(ItemType.TABLE), tb = item(ItemType.TABLE);
        raw(LinkType.ERD_REL, ta, tb);
        long pg = item(ItemType.PROGRAM);
        raw(LinkType.USES, pg, ta);
        Trace t = traces.trace(pg, 0);
        assertThat(t.downstream()).hasSize(1);
        assertThat(t.downstream().get(0).children()).isEmpty();
    }

    @Test
    void depthLimit() {
        Trace t = traces.trace(s1, 1);
        assertThat(t.upstream()).hasSize(1);
        assertThat(t.upstream().get(0).children()).isEmpty();
        assertThat(t.downstream()).hasSize(1);
        assertThat(t.downstream().get(0).children()).isEmpty();
        assertThat(t.truncated()).isFalse();
    }

    @Test
    void deletedItemsAreNotWalked() {
        delete(p1);
        Trace t = traces.trace(s1, 0);
        assertThat(t.downstream()).isEmpty();
    }

    @Test
    void truncatesAt2000() {
        long p = item(ItemType.PROGRAM);
        var creates = new ArrayList<NewItem>();
        for (int i = 0; i < 2100; i++) creates.add(new NewItem(ItemType.TABLE, null, null, Map.of("name", "t" + i)));
        var ids = items.apply(admin, project, new Batch(creates, List.of(), List.of(), List.of(), List.of())).createdIds();
        for (long id : ids) raw(LinkType.USES, p, id);
        Trace t = traces.trace(p, 0);
        assertThat(t.truncated()).isTrue();
        assertThat(all(t.downstream())).hasSize(2000);
        assertThat(all(t.upstream())).isEmpty();
    }
}
