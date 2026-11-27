package req.change;

import java.util.EnumSet;
import java.util.Set;
import req.change.Change.CommentKind;
import req.change.Change.LinkKind;
import req.meta.BaReqStatus;
import req.meta.BizReqStatus;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * The routing table: which lanes react to a change. One row per kind of change; an import's change goes only to FLOW,
 * since imports raise no 영향확인 flags and send no notifications.
 */
final class Lanes {

    private Lanes() {}

    /**
     * Links whose change is a change of the item that depends on them, told to whoever a change of that item tells and
     * raising no 영향확인 (D1 ruling): a requirement now reflected in a 테이블, a 프로그램 now using another 테이블. Links
     * between requirements are the flow's (REFINES, GOAL_REQ), a TESTS link's dependent end is a 단위테스트 nothing
     * depends on, and 논리 엔터티 ↔ 물리 테이블 (MAPS) and ERD relations are kept in history only.
     */
    private static final Set<LinkType> TELLING = EnumSet.of(LinkType.REQ_ITEM, LinkType.USES, LinkType.DESCRIBES);

    static Set<Lane> of(Change c, Origin origin) {
        Set<Lane> lanes = switch (c) {
            case Change.Content x -> lanes(x.type() == ItemType.BA_REQ, Lane.IMPACT, Lane.NOTIFY);
            case Change.Deleted x -> lanes(x.type() == ItemType.BA_REQ, Lane.IMPACT, Lane.NOTIFY);
            case Change.Restored x -> lanes(x.type() == ItemType.BA_REQ);
            case Change.Status x -> lanes(settles(x), Lane.NOTIFY);
            case Change.Linked x -> TELLING.contains(x.type()) ? lanes(false, Lane.NOTIFY)
                    : lanes(x.type() == LinkType.REFINES && x.kind() != LinkKind.ATTRS);
            case Change.Commented x -> x.kind() == CommentKind.REPLY || x.kind() == CommentKind.THREAD || !x.mentioned().isEmpty()
                    ? lanes(false, Lane.NOTIFY) : lanes(false);
            case Change.Resolved x -> lanes(false);
            case Change.RoundOpened x -> lanes(false, Lane.NOTIFY);
            case Change.Answered x -> lanes(false, Lane.NOTIFY);
            case Change.Unconfirmed x -> lanes(false, Lane.NOTIFY);
            case Change.AnswersReset x -> lanes(false, Lane.NOTIFY);
            case Change.RecipientLeft x -> lanes(true);
            case Change.Assigned x -> lanes(false, Lane.NOTIFY);
            case Change.Mentioned x -> x.users().isEmpty() ? lanes(false) : lanes(false, Lane.NOTIFY);
        };
        if (origin == Origin.IMPORT) lanes.retainAll(EnumSet.of(Lane.FLOW));
        return lanes;
    }

    /** A BA 요구사항 leaving or reaching 확인완료, or a 현업 요구사항 reaching 분석중: its 현업 요구사항 may settle. */
    private static boolean settles(Change.Status s) {
        String confirmed = BaReqStatus.CONFIRMED.label();
        return s.type() == ItemType.BA_REQ && (confirmed.equals(s.from()) || confirmed.equals(s.to()))
                || s.type() == ItemType.BIZ_REQ && BizReqStatus.ANALYZING.label().equals(s.to());
    }

    /** FLOW when {@code flow}, and the others. */
    private static Set<Lane> lanes(boolean flow, Lane... others) {
        Set<Lane> s = EnumSet.noneOf(Lane.class);
        if (flow) s.add(Lane.FLOW);
        for (Lane l : others) s.add(l);
        return s;
    }
}
