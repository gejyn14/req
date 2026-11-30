package req.item;

/**
 * A history row (op EVENT) for what changes no item value: a confirmation round opened, an answer given or reset, 영향확인
 * cleared, 해당 없음 set or undone ({@code {"reason": ...}} before and after, null for none). Written with the batch of
 * {@link ItemService#applyFlow} that goes with it, or by {@link ItemService#recordEvents}. Values are canonical Java values.
 */
public record HistoryEvent(long itemId, Kind kind, Object oldValue, Object newValue, String cause) {

    /**
     * The row's {@code field}: round, answer, impact, not_applicable, review (a 현행 분석 item confirmed: {@code {"run": label}}
     * after), proposal (a 현행 분석 proposal dismissed: {@code {"field": address, "value": ...}} before) or rollup (a
     * roll-up rule moved the status beside it: {@code {"rule": name, "to": status, "why": what held}} after) or alias (a
     * 명세's alias before and after its 소속 changed, null for none; written by the batch).
     */
    public enum Kind {
        ROUND, ANSWER, IMPACT, NOT_APPLICABLE, REVIEW, PROPOSAL, ROLLUP, ALIAS;

        String field() {
            return name().toLowerCase();
        }
    }
}
