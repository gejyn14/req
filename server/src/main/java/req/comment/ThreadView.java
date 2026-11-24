package req.comment;

import java.time.Instant;
import java.util.List;
import req.item.ItemLabel;

/**
 * One comment thread: on a row ({@code field} null) or on one cell of the item ({@code field} is its address). Only
 * threads with at least one comment not deleted exist for clients. {@code anchor} (a document range) arrives in Phase 3.
 * {@code lastActivityAt} is the latest comment, edit or resolve.
 */
public record ThreadView(long id, ItemLabel item, String field, Instant resolvedAt, Long resolvedBy, long createdBy, Instant createdAt,
        Instant lastActivityAt, List<CommentView> comments) {}
