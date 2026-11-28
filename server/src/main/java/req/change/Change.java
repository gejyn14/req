package req.change;

import com.fasterxml.jackson.annotation.JsonSubTypes;
import com.fasterxml.jackson.annotation.JsonTypeInfo;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import req.meta.ItemType;
import req.meta.LinkType;

/**
 * One committed fact the reactors may act on. Writers append every fact they commit; {@link Lanes} alone decides who
 * reacts. Stored as JSON in {@code change_queue.changes}; the format is private to this package.
 */
@JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "k")
@JsonSubTypes({
        @JsonSubTypes.Type(value = Change.Content.class, name = "Content"),
        @JsonSubTypes.Type(value = Change.Status.class, name = "Status"),
        @JsonSubTypes.Type(value = Change.Deleted.class, name = "Deleted"),
        @JsonSubTypes.Type(value = Change.Restored.class, name = "Restored"),
        @JsonSubTypes.Type(value = Change.Linked.class, name = "Linked"),
        @JsonSubTypes.Type(value = Change.Commented.class, name = "Commented"),
        @JsonSubTypes.Type(value = Change.Resolved.class, name = "Resolved"),
        @JsonSubTypes.Type(value = Change.RoundOpened.class, name = "RoundOpened"),
        @JsonSubTypes.Type(value = Change.Answered.class, name = "Answered"),
        @JsonSubTypes.Type(value = Change.Unconfirmed.class, name = "Unconfirmed"),
        @JsonSubTypes.Type(value = Change.AnswersReset.class, name = "AnswersReset"),
        @JsonSubTypes.Type(value = Change.RecipientLeft.class, name = "RecipientLeft"),
        @JsonSubTypes.Type(value = Change.Assigned.class, name = "Assigned"),
        @JsonSubTypes.Type(value = Change.Mentioned.class, name = "Mentioned")})
public sealed interface Change {

    /**
     * Code, name or a template field changed. {@code parentId}: a child's parent, else null. {@code continued}: the change
     * only went on with the same person's edit of the field minutes ago, which was told already. {@code summary}: what
     * changed, null for a row queued before D1.
     */
    record Content(long itemId, ItemType type, Long parentId, Boolean continued, Summary summary) implements Change {
        public Content {
            continued = Boolean.TRUE.equals(continued); // a row queued before the field existed has none
        }

        public Content(long itemId, ItemType type, Long parentId, Summary summary) {
            this(itemId, type, parentId, false, summary);
        }

        public Content(long itemId, ItemType type, Long parentId) {
            this(itemId, type, parentId, false, null);
        }
    }

    /** {@code rule}: the automatic rule that wrote it (O4's {@code AUTO:<name>}), or null for a person's. */
    record Status(long itemId, ItemType type, String from, String to, String rule) implements Change {

        public Status(long itemId, ItemType type, String from, String to) {
            this(itemId, type, from, to, null);
        }
    }

    /** A live item was soft-deleted; children deleted with their parent come as their own Deleted. {@code summary} as Content's. */
    record Deleted(long itemId, ItemType type, Long parentId, Summary summary) implements Change {

        public Deleted(long itemId, ItemType type, Long parentId) {
            this(itemId, type, parentId, null);
        }
    }

    record Restored(long itemId, ItemType type) implements Change {}

    record Linked(LinkType type, long fromId, long toId, LinkKind kind) implements Change {

        /**
         * Links whose change is a change of the item that depends on them, told to whoever a change of that item tells and
         * raising no 영향확인 (D1 ruling): a requirement now reflected in a 테이블, a 프로그램 now using another 테이블. Links
         * between requirements are the flow's (REFINES, GOAL_REQ), a TESTS link's dependent end is a 단위테스트 nothing
         * depends on, and 논리 엔터티 ↔ 물리 테이블 (MAPS) and ERD relations are kept in history only.
         */
        private static final Set<LinkType> TELLING = EnumSet.of(LinkType.REQ_ITEM, LinkType.USES, LinkType.DESCRIBES);

        public boolean tells() {
            return TELLING.contains(type);
        }

        /** The end that depends on the link, the one an 영향확인 travels to along it (LinkType.Impact): its change is that end's. */
        public long dependent() {
            return down() ? toId : fromId;
        }

        public long other() {
            return down() ? fromId : toId;
        }

        /** What happened, as the dependent end reads it: "사용 추가", "관련 요구사항 삭제", "사용 바뀜". */
        public String what() {
            String label = down() ? type.reverseLabel() : type.forwardLabel();
            return label + switch (kind) {
                case ADDED -> " 추가";
                case REMOVED -> " 삭제";
                case ATTRS -> " 바뀜";
            };
        }

        private boolean down() {
            return type.impact() == LinkType.Impact.DOWNSTREAM;
        }
    }

    /**
     * {@code mentioned}: the users the comment mentions; for an EDIT only those the edit added. {@code document}: the
     * thread is on a text range of the item's document.
     */
    record Commented(long itemId, long threadId, long commentId, CommentKind kind, List<Long> mentioned, Boolean document) implements Change {
        public Commented {
            mentioned = List.copyOf(mentioned);
            document = Boolean.TRUE.equals(document); // a row queued before the field existed has none
        }
    }

    /** A thread was resolved ({@code resolved}) or reopened. */
    record Resolved(long itemId, long threadId, boolean resolved) implements Change {}

    /** A BA 요구사항's confirmation round opened, asking {@code recipients} (by a request, or by a content change). */
    /** {@code note}: what the BA asked them to look at; null without one. */
    record RoundOpened(long itemId, long roundId, List<Long> recipients, String note) implements Change {
        public RoundOpened {
            recipients = List.copyOf(recipients);
        }

        public RoundOpened(long itemId, long roundId, List<Long> recipients) {
            this(itemId, roundId, recipients, null);
        }
    }

    /** A recipient answered 확인 ({@code confirmed}) or 보완요청; {@code roundClosed}: the answer ended the round. */
    record Answered(long itemId, long roundId, long requestedBy, boolean confirmed, boolean roundClosed) implements Change {}

    /** A recipient took their 확인 back (확인 취소) on the round {@code requestedBy} opened. */
    record Unconfirmed(long itemId, long roundId, long requestedBy) implements Change {}

    /** P3a: the content changed while the round was open, so the 확인 of {@code users} no longer counts. */
    record AnswersReset(long itemId, long roundId, List<Long> users) implements Change {
        public AnswersReset {
            users = List.copyOf(users);
        }
    }

    /** O5: a recipient the round still waits for was deactivated or made 조회, so the round may be complete without them. */
    record RecipientLeft(long itemId, long userId) implements Change {}

    /** The item's owner became {@code ownerId}, set by someone else (a create with an owner counts). */
    record Assigned(long itemId, ItemType type, long ownerId) implements Change {}

    /** The item's {@code field} text names {@code users} with @, whom the field's value before did not name. */
    record Mentioned(long itemId, String field, List<Long> users) implements Change {
        public Mentioned {
            users = List.copyOf(users);
        }
    }

    enum LinkKind { ADDED, REMOVED, ATTRS }

    /** THREAD: a new thread's first comment. */
    enum CommentKind { THREAD, REPLY, EDIT, DELETE }
}
