package req.comment;

import java.util.Map;
import req.meta.ItemType;

/**
 * Published after the commit of every comment change (create, reply, edit, delete, resolve, reopen) and when an item
 * with open threads is restored. {@code counts}: the item's open threads by field address, {@code "_row"} for row
 * threads; empty when none is open. {@code parentId} is the item's parent for a child type. Phase 2 hooks notifications
 * (mentions, replies) here.
 */
public record CommentsChangedEvent(long projectId, ItemType type, Long parentId, long itemId, Map<String, Integer> counts) {}
