package req.comment;

import java.time.Instant;
import java.util.List;
import req.attachment.AttachmentView;

/**
 * One comment of a thread. A deleted one keeps its place, id and author with {@code deleted} set and no body, mentions
 * or attachments ("삭제된 댓글입니다"). {@code attachments}: its files not removed, in upload order.
 */
public record CommentView(long id, long threadId, long authorId, String body, List<Long> mentions, Instant createdAt, Instant editedAt,
        boolean deleted, List<AttachmentView> attachments) {

    CommentView withAttachments(List<AttachmentView> files) {
        return new CommentView(id, threadId, authorId, body, mentions, createdAt, editedAt, deleted, List.copyOf(files));
    }
}
