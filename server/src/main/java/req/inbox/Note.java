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

    /** With the user and the kind, what the note's unread row is one of while its kind coalesces: its item, or its actor. */
    public long about() {
        return kind.per() == NoteKind.Per.ACTOR ? actorId : itemId;
    }
}
