package req.comment;

import java.time.Instant;
import java.util.List;

/**
 * One comment of a thread. A deleted one keeps its place, id and author with {@code deleted} set and no body or
 * mentions ("삭제된 댓글입니다"). The id stays stable: attachments (Task 13) refer to it.
 */
public record CommentView(long id, long threadId, long authorId, String body, List<Long> mentions, Instant createdAt, Instant editedAt,
        boolean deleted) {}
