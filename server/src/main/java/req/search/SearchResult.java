package req.search;

import java.util.List;

/** What a search found: items and comments, each best first. */
public record SearchResult(List<ItemHit> items, List<CommentHit> comments) {
    static final SearchResult EMPTY = new SearchResult(List.of(), List.of());
}
