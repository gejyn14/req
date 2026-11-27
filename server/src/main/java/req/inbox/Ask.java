package req.inbox;

import java.util.List;
import java.util.Map;
import req.change.Change;
import req.change.Summary;
import req.meta.LinkType;

/**
 * What one change asks the bell to tell, before its audience is resolved to users: the routing table of P5, P5b and P3a,
 * one row per kind of change. Who is left out (the actor, deactivated users) is {@link Inbox#write}'s rule, for every
 * kind alike.
 */
record Ask(NoteKind kind, long itemId, Audience to, Map<String, Object> detail, Summary summary) {

    Ask(NoteKind kind, long itemId, Audience to, Map<String, Object> detail) {
        this(kind, itemId, to, detail, null);
    }

    /** Who a note goes to. */
    sealed interface Audience {
        /** P5's "linked to the item": its owner and creator, and those of the live items REFINES links to it (requirements). */
        record Linked(long itemId) implements Audience {}

        /** The item's owner and creator, and a child's parent's. */
        record Item(long itemId) implements Audience {}

        /** Who wrote the item (none for an imported one). */
        record Author(long itemId) implements Audience {}

        /** Who started the thread or wrote a live comment in it. */
        record Thread(long threadId) implements Audience {}

        record Users(List<Long> ids) implements Audience {}
    }

    private static final String ROLLUP = "AUTO:ROLLUP";

    static List<Ask> of(Change c) {
        return switch (c) {
            // P5b: a child's change is its parent's, naming the child, and a delete is a change.
            case Change.Content x when x.continued() -> List.of();
            case Change.Content x -> List.of(x.parentId() == null ? change(x.itemId(), Map.of(), x.summary())
                    : change(x.parentId(), Map.of("childId", x.itemId()), x.summary()));
            case Change.Deleted x -> List.of(x.parentId() == null ? change(x.itemId(), Map.of("deleted", true), x.summary())
                    : change(x.parentId(), Map.of("childId", x.itemId()), x.summary()));
            // P2's roll-up is news to who wrote the 현업 요구사항; the BA whose 요구사항 moved it hears of that one
            case Change.Status x -> List.of(new Ask(NoteKind.STATUS, x.itemId(),
                    ROLLUP.equals(x.rule()) ? new Audience.Author(x.itemId()) : new Audience.Linked(x.itemId()),
                    Map.of("from", x.from() == null ? "" : x.from(), "to", x.to() == null ? "" : x.to())));
            case Change.Commented x -> commented(x);
            case Change.RoundOpened x -> List.of(new Ask(NoteKind.CONFIRM_REQUEST, x.itemId(), new Audience.Users(x.recipients()),
                    x.note() == null ? Map.of("roundId", x.roundId()) : Map.of("roundId", x.roundId(), "line", x.note())));
            case Change.Answered x -> List.of(new Ask(NoteKind.CONFIRM_RESULT, x.itemId(), new Audience.Users(List.of(x.requestedBy())),
                    Map.of("roundId", x.roundId(), "confirmed", x.confirmed(), "closed", x.roundClosed())));
            case Change.Unconfirmed x -> List.of(new Ask(NoteKind.CONFIRM_RESULT, x.itemId(), new Audience.Users(List.of(x.requestedBy())),
                    Map.of("roundId", x.roundId(), "undone", true)));
            // P3a: the 확인 they gave no longer counts.
            case Change.AnswersReset x -> List.of(new Ask(NoteKind.CHANGE, x.itemId(), new Audience.Users(x.users()), Map.of("reset", true)));
            case Change.Assigned x -> List.of(new Ask(NoteKind.ASSIGNED, x.itemId(), new Audience.Users(List.of(x.ownerId())), Map.of()));
            case Change.Restored x -> List.of();
            case Change.Linked x -> List.of(); // NotifyReactor reads its ends first: linked(x, ends)
            case Change.Resolved x -> List.of();
            case Change.RecipientLeft x -> List.of();
            case Change.Mentioned x -> List.of(new Ask(NoteKind.TEXT_MENTION, x.itemId(), new Audience.Users(x.users()), Map.of("field", x.field())));
        };
    }

    /**
     * A link added, removed or changed is a change of the end that depends on it, the end an 영향확인 would travel to along
     * it (LinkType.Impact), or of that end's parent, for whoever a change of that item tells: "사용 추가: TBL-00140",
     * "C0 관련 요구사항 삭제: …". Only the links that tell come here (req.change.Lanes); none raises 영향확인. None when
     * an end is gone.
     */
    static List<Ask> linked(Change.Linked x, Map<Long, Recipients.End> ends) {
        boolean down = x.type().impact() == LinkType.Impact.DOWNSTREAM;
        Recipients.End mine = ends.get(down ? x.toId() : x.fromId());
        Recipients.End other = ends.get(down ? x.fromId() : x.toId());
        if (mine == null || other == null) return List.of();
        String did = switch (x.kind()) {
            case ADDED -> " 추가";
            case REMOVED -> " 삭제";
            case ATTRS -> " 바뀜";
        };
        String what = (mine.parentId() == null ? "" : mine.code() + " ") + (down ? x.type().reverseLabel() : x.type().forwardLabel()) + did;
        Summary said = Summary.of(new Summary.Line("link:" + x.type() + ":" + mine.id() + ":" + other.id(), what, null, other.code(), null));
        Map<String, Object> detail = mine.parentId() == null ? Map.of(LINK, true) : Map.of(LINK, true, "childId", mine.id());
        return List.of(change(mine.root(), detail, said));
    }

    /** The detail key of a note a link made: one event's link notes to one person are folded into one (NotifyReactor). */
    static final String LINK = "link";

    private static Ask change(long itemId, Map<String, Object> detail, Summary summary) {
        return new Ask(NoteKind.CHANGE, itemId, new Audience.Linked(itemId), detail, summary);
    }

    /**
     * MENTION to the users it names (an edit: those it added); a new thread also to the item's owner and creator, so a
     * question asked without @ reaches whoever wrote the item; a REPLY also to the thread's people. A thread on the
     * document's text says so, for the bell to open it there.
     */
    private static List<Ask> commented(Change.Commented x) {
        Map<String, Object> where = x.document() ? Map.of("threadId", x.threadId(), "commentId", x.commentId(), "document", true)
                : Map.of("threadId", x.threadId(), "commentId", x.commentId());
        Ask mention = new Ask(NoteKind.MENTION, x.itemId(), new Audience.Users(x.mentioned()), where);
        Ask reply = new Ask(NoteKind.REPLY, x.itemId(), new Audience.Thread(x.threadId()), where);
        Ask thread = new Ask(NoteKind.COMMENT, x.itemId(), new Audience.Item(x.itemId()), where);
        return switch (x.kind()) {
            case THREAD -> x.mentioned().isEmpty() ? List.of(thread) : List.of(mention, thread);
            case EDIT -> x.mentioned().isEmpty() ? List.of() : List.of(mention);
            case REPLY -> x.mentioned().isEmpty() ? List.of(reply) : List.of(mention, reply);
            case DELETE -> List.of();
        };
    }
}
