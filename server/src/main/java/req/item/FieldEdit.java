package req.item;

/**
 * Sets one cell. {@code field} is an address: {@code code}, {@code name}, {@code biz}, {@code system}, {@code origin},
 * {@code owner}, {@code status} or {@code fields.<key>}.
 */
public record FieldEdit(long itemId, String field, Object value) {}
