package req.search;

import java.util.List;
import req.link.ItemRef;

/**
 * A likely other end of one kind of link an item could take, for 연결 추가 (GET /api/items/{id}/link-suggestions).
 * {@code score}: the text closeness plus the boosts that apply ({@link LinkRanking}); {@code why} in that order.
 */
public record LinkSuggestion(ItemRef item, double score, List<Why> why) {

    /** Why it is suggested. The web says 본문에서 언급, 이름이 비슷함, 같은 업무, 이웃이 연결함. */
    public enum Why { MENTION, NAME, SAME_BIZ, NEIGHBOUR }
}
