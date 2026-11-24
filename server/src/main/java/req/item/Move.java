package req.item;

/** Puts the item right after {@code afterId} in its own list; {@code afterId == null} puts it first. */
public record Move(long itemId, Long afterId) {}
