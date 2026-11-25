package req.item;

/**
 * A history row (op EVENT) for what changes no item value: a confirmation round opened, an answer given or reset, 영향확인
 * cleared. Written with the batch of {@link ItemService#applyFlow} that goes with it. Values are canonical Java values.
 */
public record HistoryEvent(long itemId, Kind kind, Object oldValue, Object newValue, String cause) {

    /** The row's {@code field}: round, answer or impact. */
    public enum Kind {
        ROUND, ANSWER, IMPACT;

        String field() {
            return name().toLowerCase();
        }
    }
}
