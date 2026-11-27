package req.item;

/**
 * A history row (op EVENT) for what changes no item value: a confirmation round opened, an answer given or reset, 영향확인
 * cleared, 해당 없음 set or undone ({@code {"reason": ...}} before and after, null for none). Written with the batch of
 * {@link ItemService#applyFlow} that goes with it, or by {@link ItemService#recordEvents}. Values are canonical Java values.
 */
public record HistoryEvent(long itemId, Kind kind, Object oldValue, Object newValue, String cause) {

    /** The row's {@code field}: round, answer, impact or not_applicable. */
    public enum Kind {
        ROUND, ANSWER, IMPACT, NOT_APPLICABLE;

        String field() {
            return name().toLowerCase();
        }
    }
}
