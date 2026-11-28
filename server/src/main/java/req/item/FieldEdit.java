package req.item;

/**
 * Sets one cell. {@code field} is an address: {@code code}, {@code name}, {@code biz}, {@code system}, {@code origin},
 * {@code owner}, {@code status} or {@code fields.<key>}. {@code reason}: why a 산출물 leaves 작성완료, which only that
 * move needs and which becomes a row comment (req.flow.Transitions); null otherwise.
 */
public record FieldEdit(long itemId, String field, Object value, String reason) {

    public FieldEdit(long itemId, String field, Object value) {
        this(itemId, field, value, null);
    }
}
