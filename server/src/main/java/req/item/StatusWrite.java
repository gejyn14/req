package req.item;

/** One status cell a 흐름 transition writes ({@link ItemService#applyFlow}), with why: its history row's cause. */
public record StatusWrite(long itemId, String status, String cause) {}
