package req.change;

import java.util.EnumSet;
import java.util.Set;
import req.change.Change.CommentKind;
import req.change.Change.LinkKind;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * The routing table: which lanes react to a change. One row per kind of change; an import's change goes only to FLOW,
 * since imports raise no 영향확인 flags and send no notifications.
 */
final class Lanes {

    private static final String CONFIRMED = "확인완료";
    private static final String ANALYZING = "분석중";

    private Lanes() {}

    static Set<Lane> of(Change c, Origin origin) {
        Set<Lane> lanes = switch (c) {
            case Change.Content x -> lanes(x.type() == ItemType.BA_REQ, Lane.IMPACT, Lane.NOTIFY);
            case Change.Deleted x -> lanes(x.type() == ItemType.BA_REQ, Lane.IMPACT, Lane.NOTIFY);
            case Change.Restored x -> lanes(x.type() == ItemType.BA_REQ);
            case Change.Status x -> lanes(settles(x), Lane.NOTIFY);
            case Change.Linked x -> lanes(x.type() == LinkType.REFINES && x.kind() != LinkKind.ATTRS);
            case Change.Commented x -> x.kind() == CommentKind.REPLY || !x.mentioned().isEmpty() ? lanes(false, Lane.NOTIFY) : lanes(false);
            case Change.Resolved x -> lanes(false);
        };
        if (origin == Origin.IMPORT) lanes.retainAll(EnumSet.of(Lane.FLOW));
        return lanes;
    }

    /** A BA 요구사항 leaving or reaching 확인완료, or a 현업 요구사항 reaching 분석중: its 현업 요구사항 may settle. */
    private static boolean settles(Change.Status s) {
        return s.type() == ItemType.BA_REQ && (CONFIRMED.equals(s.from()) || CONFIRMED.equals(s.to()))
                || s.type() == ItemType.BIZ_REQ && ANALYZING.equals(s.to());
    }

    /** FLOW when {@code flow}, and the others. */
    private static Set<Lane> lanes(boolean flow, Lane... others) {
        Set<Lane> s = EnumSet.noneOf(Lane.class);
        if (flow) s.add(Lane.FLOW);
        for (Lane l : others) s.add(l);
        return s;
    }
}
