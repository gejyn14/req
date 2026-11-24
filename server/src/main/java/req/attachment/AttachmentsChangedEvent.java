package req.attachment;

import req.meta.ItemType;

/**
 * Published after the commit of every change to an item's attachments (add, remove, restore) and when an item with
 * attachments is restored. {@code count}: the item's attachments now (not removed). {@code parentId} is the item's
 * parent for a child type. Attachments of comments are not counted: their thread shows them.
 */
public record AttachmentsChangedEvent(long projectId, ItemType type, Long parentId, long itemId, int count) {}
