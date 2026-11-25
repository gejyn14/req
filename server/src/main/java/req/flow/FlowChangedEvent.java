package req.flow;

import req.meta.ItemType;

/**
 * Published after the commit that opened, answered, reset or closed a round of the item: answers change no item column,
 * so no {@code items} broadcast tells the drawers. {@code parentId} is null for the two workflow types.
 */
public record FlowChangedEvent(long projectId, ItemType type, Long parentId, long itemId) {}
