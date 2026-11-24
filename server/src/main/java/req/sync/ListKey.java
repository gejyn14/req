package req.sync;

import req.meta.ItemType;

/**
 * One list a grid can show: the items of a type in a project, or for a child type with {@code parentId} set, the
 * children of that one parent. {@code parentId == null} for a child type is the list of every child.
 */
public record ListKey(long projectId, ItemType type, Long parentId) {}
