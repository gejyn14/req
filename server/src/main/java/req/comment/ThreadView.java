package req.comment;

import java.time.Instant;
import java.util.List;
import req.item.ItemLabel;

/**
 * One comment thread: on a row ({@code field} and {@code anchor} null), on one cell of the item ({@code field} is its
 * address) or on a text range of its document ({@code anchor}). Only threads with at least one comment not deleted exist
 * for clients. {@code lastActivityAt} is the latest comment, edit or resolve.
 */
public record ThreadView(long id, ItemLabel item, String field, RangeAnchor anchor, Instant resolvedAt, Long resolvedBy, long createdBy,
        Instant createdAt, Instant lastActivityAt, List<CommentView> comments) {}
