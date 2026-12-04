package req.change;

import static org.assertj.core.api.Assertions.assertThat;
import static req.change.Lane.FLOW;
import static req.change.Lane.IMPACT;
import static req.change.Lane.NOTIFY;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;
import req.change.Change.CommentKind;
import req.change.Change.LinkKind;
import req.meta.ItemType;
import req.meta.LinkType;

class LanesTest {

    private record Row(Change change, Set<Lane> byUser) {}

    private static Set<Lane> lanes(Lane... l) {
        return l.length == 0 ? EnumSet.noneOf(Lane.class) : EnumSet.of(l[0], l);
    }

    /**
     * P3: a BA 요구사항's content and its 확인완료 move the flow; P2: a BIZ_REQ entering 분석중, a BA_REQ deleted or restored and
     * REFINES links settle it. The RFP 요구사항 roll-up: a BIZ_REQ reaching or leaving 반영완료 or 반려, deleted or restored,
     * a GOAL_REQ link and the 과제's own status settle it. P4: content and deletes raise flags. P5: content, deletes and status notify, and so do a
     * reply and a comment that mentions someone (for an edit, someone it added). Nothing reacts to link attributes, other
     * link types, comment deletes or resolving. P3: a round opened, an answer and answers reset notify; a recipient
     * deactivated mid-round moves the flow (O5). §6.10: a body that mentions someone new notifies. I1: an IT 요건 never
     * moves the flow, not even at 확정 or through its links.
     */
    private static final List<Row> TABLE = List.of(
            new Row(new Change.Content(1, ItemType.SCREEN, null), lanes(IMPACT, NOTIFY)),
            new Row(new Change.Content(2, ItemType.TABLE_COLUMN, 9L), lanes(IMPACT, NOTIFY)),
            new Row(new Change.Content(3, ItemType.BIZ_REQ, null), lanes(IMPACT, NOTIFY)),
            new Row(new Change.Content(4, ItemType.BA_REQ, null), lanes(FLOW, IMPACT, NOTIFY)),
            new Row(new Change.Deleted(5, ItemType.PROGRAM, null), lanes(IMPACT, NOTIFY)),
            new Row(new Change.Deleted(6, ItemType.BA_REQ, null), lanes(FLOW, IMPACT, NOTIFY)),
            new Row(new Change.Restored(7, ItemType.SCREEN), lanes()),
            new Row(new Change.Restored(8, ItemType.BA_REQ), lanes(FLOW)),
            new Row(new Change.Status(10, ItemType.SCREEN, "작성중", "검토중"), lanes(NOTIFY)),
            new Row(new Change.Status(11, ItemType.GOAL, "진행중", "완료"), lanes(FLOW, NOTIFY)),
            new Row(new Change.Status(12, ItemType.BA_REQ, "확인요청", "확인완료"), lanes(FLOW, NOTIFY)),
            new Row(new Change.Status(13, ItemType.BA_REQ, "확인완료", "확인요청"), lanes(FLOW, NOTIFY)),
            new Row(new Change.Status(14, ItemType.BA_REQ, "작성중", "확인요청"), lanes(NOTIFY)),
            new Row(new Change.Status(15, ItemType.BIZ_REQ, "제출", "분석중"), lanes(FLOW, NOTIFY)),
            new Row(new Change.Status(16, ItemType.BIZ_REQ, "분석중", "반영완료"), lanes(FLOW, NOTIFY)),
            new Row(new Change.Status(16, ItemType.BIZ_REQ, "작성중", "제출"), lanes(NOTIFY)),
            new Row(new Change.Deleted(16, ItemType.BIZ_REQ, null), lanes(FLOW, IMPACT, NOTIFY)),
            new Row(new Change.Restored(16, ItemType.BIZ_REQ), lanes(FLOW)),
            new Row(new Change.Linked(LinkType.GOAL_REQ, 24, 16, LinkKind.ADDED), lanes(FLOW)),
            new Row(new Change.Linked(LinkType.GOAL_REQ, 24, 16, LinkKind.REMOVED), lanes(FLOW)),
            new Row(new Change.Linked(LinkType.REFINES, 20, 21, LinkKind.ADDED), lanes(FLOW)),
            new Row(new Change.Linked(LinkType.REFINES, 20, 21, LinkKind.REMOVED), lanes(FLOW)),
            new Row(new Change.Linked(LinkType.REFINES, 20, 21, LinkKind.ATTRS), lanes()),
            new Row(new Change.Content(17, ItemType.IT_REQ, null), lanes(IMPACT, NOTIFY)),
            new Row(new Change.Deleted(18, ItemType.IT_REQ, null), lanes(IMPACT, NOTIFY)),
            new Row(new Change.Restored(19, ItemType.IT_REQ), lanes()),
            new Row(new Change.Status(19, ItemType.IT_REQ, "검토중", "확정"), lanes(NOTIFY)),
            new Row(new Change.Linked(LinkType.GOAL_IT, 24, 19, LinkKind.ADDED), lanes()),
            new Row(new Change.Linked(LinkType.IT_BA, 19, 21, LinkKind.ADDED), lanes()),
            // D1: a link coming, changing or going is told as a change of the end that depends on it, and raises no 영향확인
            new Row(new Change.Linked(LinkType.USES, 22, 23, LinkKind.ADDED), lanes(NOTIFY)),
            new Row(new Change.Linked(LinkType.USES, 22, 23, LinkKind.ATTRS), lanes(NOTIFY)),
            new Row(new Change.Linked(LinkType.REQ_ITEM, 21, 22, LinkKind.REMOVED), lanes(NOTIFY)),
            new Row(new Change.Linked(LinkType.REQ_ITEM, 19, 22, LinkKind.ADDED), lanes(NOTIFY)),
            new Row(new Change.Linked(LinkType.MAPS, 26, 23, LinkKind.ADDED), lanes()),
            new Row(new Change.Linked(LinkType.TESTS, 22, 24, LinkKind.ADDED), lanes()),
            new Row(new Change.Linked(LinkType.ERD_REL, 23, 25, LinkKind.ADDED), lanes()),
            new Row(new Change.Commented(30, 1, 1, CommentKind.THREAD, List.of(5L), false), lanes(NOTIFY)),
            new Row(new Change.Commented(30, 1, 1, CommentKind.THREAD, List.of(), false), lanes(NOTIFY)),
            new Row(new Change.Commented(30, 1, 2, CommentKind.REPLY, List.of(), false), lanes(NOTIFY)),
            new Row(new Change.Commented(30, 1, 2, CommentKind.REPLY, List.of(5L), false), lanes(NOTIFY)),
            new Row(new Change.Commented(30, 1, 2, CommentKind.EDIT, List.of(6L), false), lanes(NOTIFY)),
            new Row(new Change.Commented(30, 1, 2, CommentKind.EDIT, List.of(), false), lanes()),
            new Row(new Change.Commented(30, 1, 2, CommentKind.DELETE, List.of(), false), lanes()),
            new Row(new Change.Resolved(30, 1, true), lanes()),
            new Row(new Change.Resolved(30, 1, false), lanes()),
            new Row(new Change.RoundOpened(40, 1, List.of(5L, 6L)), lanes(NOTIFY)),
            new Row(new Change.Answered(40, 1, 7, true, false), lanes(NOTIFY)),
            new Row(new Change.Answered(40, 1, 7, false, true), lanes(NOTIFY)),
            new Row(new Change.AnswersReset(40, 1, List.of(5L)), lanes(NOTIFY)),
            new Row(new Change.RecipientLeft(40, 5), lanes(FLOW)),
            new Row(new Change.Mentioned(50, "content", List.of(5L)), lanes(NOTIFY)),
            new Row(new Change.Mentioned(50, "content", List.of()), lanes()));

    @Test
    void aPersonsChangeGoesToTheLanesThatReactToIt() {
        for (Row r : TABLE) assertThat(Lanes.of(r.change(), Origin.USER)).as("%s", r.change()).isEqualTo(r.byUser());
    }

    /** P4 and P5: imports raise no flags and send no notifications; the flow still follows what they changed. */
    @Test
    void anImportsChangeGoesOnlyToFlow() {
        for (Row r : TABLE) {
            Set<Lane> expected = r.byUser().contains(FLOW) ? lanes(FLOW) : lanes();
            assertThat(Lanes.of(r.change(), Origin.IMPORT)).as("%s", r.change()).isEqualTo(expected);
        }
    }

    /**
     * Every workflow status pair: FLOW hears a BA 요구사항 leaving or reaching 확인완료 (its 현업 요구사항 settles), a 현업
     * 요구사항 reaching 분석중 (it may already be 반영완료), and one reaching or leaving 반영완료 or 반려 (its RFP 요구사항
     * settles). The automatic transitions the flow writes come back once and settle where they are, so the chain stops.
     */
    @Test
    void flowHearsOnlyTheStatusMovesItSettles() {
        List<String> heard = new ArrayList<>();
        for (ItemType t : List.of(ItemType.BIZ_REQ, ItemType.BA_REQ)) {
            for (String from : t.defaultStatuses()) {
                for (String to : t.defaultStatuses()) {
                    if (from.equals(to)) continue;
                    if (Lanes.of(new Change.Status(1, t, from, to), Origin.USER).contains(FLOW)) heard.add(t + " " + from + ">" + to);
                }
            }
        }
        assertThat(heard).containsExactlyInAnyOrder(
                "BIZ_REQ 작성중>분석중", "BIZ_REQ 제출>분석중", "BIZ_REQ 반영완료>분석중", "BIZ_REQ 반려>분석중",
                "BIZ_REQ 작성중>반영완료", "BIZ_REQ 제출>반영완료", "BIZ_REQ 분석중>반영완료", "BIZ_REQ 반려>반영완료",
                "BIZ_REQ 작성중>반려", "BIZ_REQ 제출>반려", "BIZ_REQ 분석중>반려", "BIZ_REQ 반영완료>반려",
                "BIZ_REQ 반영완료>작성중", "BIZ_REQ 반영완료>제출", "BIZ_REQ 반려>작성중", "BIZ_REQ 반려>제출",
                "BA_REQ 작성중>확인완료", "BA_REQ 확인요청>확인완료", "BA_REQ 보완요청>확인완료",
                "BA_REQ 확인완료>작성중", "BA_REQ 확인완료>확인요청", "BA_REQ 확인완료>보완요청");
    }
}
