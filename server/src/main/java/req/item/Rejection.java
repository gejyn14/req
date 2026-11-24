package req.item;

/**
 * One refused part of a batch. {@code createIndex} points into {@code creates}; {@code itemId} names an existing item;
 * {@code field} is the cell's address, or null when the whole create, delete, restore or move was refused.
 */
public record Rejection(Integer createIndex, Long itemId, String field, String code, String message) {}
