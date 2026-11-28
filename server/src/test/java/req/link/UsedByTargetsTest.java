package req.link;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import req.meta.ItemType;
import req.meta.LinkType;

class UsedByTargetsTest extends LinkTestSupport {

    @BeforeEach
    void setUp() {
        setUpProject();
    }

    private List<Long> used(long req) {
        return links.usedByTargets(req).stream().map(u -> u.item().id()).toList();
    }

    @Test
    void offersWhatTheLinked화면Uses_twoStepsDeep_notWhatIsLinkedAlready_norDeletedOnes() {
        long ba = item(ItemType.BA_REQ), scr = item(ItemType.SCREEN), pgm = item(ItemType.PROGRAM), sub = item(ItemType.PROGRAM);
        long tbl = item(ItemType.TABLE), far = item(ItemType.TABLE), linked = item(ItemType.PROGRAM), gone = item(ItemType.PROGRAM);
        links.add(admin, LinkType.REQ_ITEM, ba, scr, Map.of());
        links.add(admin, LinkType.REQ_ITEM, ba, linked, Map.of());
        raw(LinkType.USES, scr, pgm);
        raw(LinkType.USES, scr, linked);
        raw(LinkType.USES, scr, gone);
        raw(LinkType.USES, pgm, tbl);
        raw(LinkType.USES, pgm, sub);
        raw(LinkType.USES, sub, far);
        delete(gone);

        assertThat(used(ba)).containsExactlyInAnyOrder(pgm, sub, tbl);
        String scrCode = jdbc.sql("select code from item where id = ?").param(scr).query(String.class).single();
        assertThat(links.usedByTargets(ba)).allSatisfy(u -> assertThat(u.via()).isEqualTo(scrCode));

        // once linked, the 프로그램 is a 산출물 of its own: what it uses two steps down comes in (far, through sub)
        links.addTargets(admin, LinkType.REQ_ITEM, ba, List.of(pgm, tbl));
        assertThat(used(ba)).containsExactlyInAnyOrder(sub, far);
        assertThat(used(item(ItemType.BA_REQ))).isEmpty();
    }
}
