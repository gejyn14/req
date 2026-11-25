package req.inbox;

import java.time.Instant;
import java.util.Map;

/**
 * One notification to write. {@code count}: 1 for one event, or for IMPACT the user's open flags from the source.
 * {@code detail} per kind: MENTION and REPLY {threadId, commentId}; CONFIRM_REQUEST {roundId}; CONFIRM_RESULT {roundId,
 * confirmed, closed}; ASSIGNED {}; STATUS {from, to}; CHANGE {} or {deleted} or {reset}; IMPACT {}.
 */
public record Note(long userId, long projectId, NoteKind kind, long itemId, long actorId, int count, Instant at, Map<String, Object> detail) {

    public Note {
        detail = Map.copyOf(detail);
    }
}
