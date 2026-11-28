package req.link;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import req.auth.Role;
import req.baseline.BaselineService;
import req.common.ApiException;
import req.item.HistoryEntry;
import req.item.HistoryService;
import req.meta.ItemType;
import req.meta.LinkType;
import req.spec.DevSpec;
import req.spec.DevSpecService;
import req.support.TestSession;

/** 연결 메모: a note on a 요구사항 → 산출물 link says what the 산출물 must change. */
class LinkNoteTest extends LinkTestSupport {

    @Autowired HistoryService history;
    @Autowired DevSpecService specs;
    @Autowired BaselineService baselines;

    private long ba;
    private long screen;

    @BeforeEach
    void init() {
        setUpProject();
        ba = item(ItemType.BA_REQ);
        screen = item(ItemType.SCREEN);
    }

    private ApiException refused(Map<String, Object> attrs) {
        try {
            links.add(admin, LinkType.REQ_ITEM, ba, screen, attrs);
        } catch (ApiException e) {
            return e;
        }
        throw new AssertionError("expected the note to be refused");
    }

    @Test
    void aNoteIsKeptTrimmedAndABlankOneLeavesNone() {
        LinkView v = links.add(admin, LinkType.REQ_ITEM, ba, screen, Map.of("note", "  한도 조회 칸을 추가  "));
        assertThat(v.attrs()).isEqualTo(Map.of("note", "한도 조회 칸을 추가"));
        assertThat(links.updateAttrs(admin, v.id(), Map.of("note", "   ")).attrs()).isEmpty();
    }

    @Test
    void aNoteOfFiveHundredCharactersGoesAndOneMoreDoesNot() {
        assertThat(links.add(admin, LinkType.REQ_ITEM, ba, screen, Map.of("note", "가".repeat(500))).attrs().get("note")).hasToString("가".repeat(500));
        long other = item(ItemType.SCREEN);
        ApiException e = null;
        try {
            links.add(admin, LinkType.REQ_ITEM, ba, other, Map.of("note", "가".repeat(501)));
        } catch (ApiException x) {
            e = x;
        }
        assertThat(e).isNotNull();
        assertThat(e.status().value()).isEqualTo(400);
        assertThat(e.getMessage()).contains("500자");
    }

    @Test
    void aNoteIsPlainTextOnlyAndOnlyOnARequirementToItsDeliverable() {
        assertThat(refused(Map.of("note", 7)).status().value()).isEqualTo(400);
        long pgm = item(ItemType.PROGRAM), tbl = item(ItemType.TABLE);
        try {
            links.add(admin, LinkType.USES, pgm, tbl, Map.of("note", "x"));
            throw new AssertionError("a 사용 link takes no note");
        } catch (ApiException e) {
            assertThat(e.status().value()).isEqualTo(400);
        }
    }

    @Test
    void changingTheNoteWritesHistoryOnBothEndsAndTheBaselineKeepsIt() {
        LinkView v = links.add(admin, LinkType.REQ_ITEM, ba, screen, Map.of());
        links.updateAttrs(admin, v.id(), Map.of("note", "조회 조건을 바꾼다"));
        for (long id : new long[] {ba, screen}) {
            HistoryEntry h = history.list(id).stream().filter(x -> "link.REQ_ITEM".equals(x.field())).reduce((x, y) -> y).orElseThrow();
            assertThat(h.op()).isEqualTo("UPDATE");
            assertThat(h.newValue().toString()).contains("조회 조건을 바꾼다");
            assertThat(h.oldValue().toString()).doesNotContain("조회 조건");
        }
        long baseline = baselines.create(admin, project, "설계 확정", null, null).id();
        String kept = jdbc.sql("select attrs ->> 'note' from baseline_link where baseline_id = ? and link_id = ?").param(baseline).param(v.id())
                .query(String.class).single();
        assertThat(kept).isEqualTo("조회 조건을 바꾼다");
    }

    @Test
    void theDevSpecCarriesTheNoteAtBothEnds() {
        links.add(admin, LinkType.REQ_ITEM, ba, screen, Map.of("note", "조회 조건을 바꾼다"));
        for (long root : new long[] {ba, screen}) {
            DevSpec spec = specs.spec(root, null);
            var items = spec.sections().stream().flatMap(s -> s.items().stream()).filter(i -> !i.via().isEmpty()).toList();
            assertThat(items).as("the other end of the link, from %d", root).isNotEmpty();
            assertThat(items.stream().flatMap(i -> i.via().stream()).map(DevSpec.Via::attrs).toList())
                    .contains(Map.of("note", "조회 조건을 바꾼다"));
        }
    }

    @Test
    void whoMayEditTheLinkMayEditItsNote() {
        LinkView v = links.add(admin, LinkType.REQ_ITEM, ba, screen, Map.of());
        TestSession viewer = user(Role.VIEWER);
        assertThat(viewer.patch("/api/links/" + v.id(), Map.of("attrs", Map.of("note", "x"))).status()).isEqualTo(403);
        assertThat(admin().patch("/api/links/" + v.id(), Map.of("attrs", Map.of("note", "ok"))).status()).isEqualTo(200);
    }
}
