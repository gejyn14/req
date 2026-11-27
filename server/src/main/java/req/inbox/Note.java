package req.inbox;

import java.time.Instant;
import java.util.Map;
import req.change.Summary;

/**
 * One notification to write. {@code count}: 1 for one event, or for IMPACT the user's open flags from the source.
 * {@code detail} per kind: MENTION, REPLY and COMMENT {threadId, commentId}; CONFIRM_REQUEST {roundId}; CONFIRM_RESULT {roundId,
 * confirmed, closed}, or {roundId, undone} for a 확인 취소; TEXT_MENTION {field}; ASSIGNED {}; STATUS {from, to}; CHANGE {} or {deleted} or {reset}, or {childId} for a child changed or deleted; IMPACT {}.
 * {@code summary}: what a CHANGE's change did, or for IMPACT what the source's changes did since its flags were raised;
 * null for the other kinds.
 */
public record Note(long userId, long projectId, NoteKind kind, long itemId, long actorId, int count, Instant at, Map<String, Object> detail,
        Summary summary) {

    public Note {
        detail = Map.copyOf(detail);
    }

    public Note(long userId, long projectId, NoteKind kind, long itemId, long actorId, int count, Instant at, Map<String, Object> detail) {
        this(userId, projectId, kind, itemId, actorId, count, at, detail, null);
    }

    /**
     * The kind of the unread row the note joins. A change of an item and the 영향확인 it raises are one note to whoever both
     * reach (the 담당 of a 테이블 whose 프로그램 use it): the IMPACT one, whose count and lines say both. A 다시 확인 keeps
     * its own row: it asks something else.
     */
    public NoteKind row() {
        return kind == NoteKind.CHANGE && !detail.containsKey("reset") ? NoteKind.IMPACT : kind;
    }

    /** With the user and the row's kind, what the note's unread row is one of while its kind coalesces: its item, or its actor. */
    public long about() {
        return kind.per() == NoteKind.Per.ACTOR ? actorId : itemId;
    }
}
